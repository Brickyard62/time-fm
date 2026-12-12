package com.timefm.tv;

import android.content.SharedPreferences;
import android.util.Base64;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.URL;
import java.security.SecureRandom;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.TimeUnit;

import javax.net.ssl.HttpsURLConnection;

import okhttp3.OkHttpClient;
import okhttp3.Request;
import okhttp3.Response;
import okhttp3.WebSocket;
import okhttp3.WebSocketListener;

/**
 * Ring "Front Door" live-view manager (v1.5).
 *
 * Security contract:
 *  - The Ring refresh token and signaling ticket NEVER enter page JS.
 *    The page only sends/receives WebRTC SDP/ICE JSON through the bridge.
 *  - Refresh token lives only in SharedPreferences on the TV; it rotates
 *    on every OAuth exchange and the new value is persisted immediately.
 *  - Pairing password never touches the TV (phone + relay only).
 *
 * Protocol follows the behavior of the unofficial ring-client-api
 * (MIT-licensed reference implementation, reimplemented here):
 *  OAuth password/refresh grants at oauth.ring.com with
 *  client_id=ring_official_android + hardware_id header; device list at
 *  api.ring.com/clients_api/ring_devices; signaling ticket from
 *  clap/ticket/request/signalsocket; WebSocket signaling to
 *  api.prod.signalling.ring.devices.a2z.com with
 *  User-Agent: android:com.ringapp (required, hence native signaling);
 *  live_view offer, ice trickle, sdp answer, ping every 5s,
 *  activate_session + stream_options after the answer (extends the
 *  default ~70s session limit).
 */
public class RingManager {

    public interface Listener {
        /** Sanitized signaling JSON for the page (SDP/ICE/notifications). */
        void onSignal(String json);
        /** Status JSON for the page (state/device/diagnostics, no secrets). */
        void onState(String json);
    }

    private static final String UA = "android:com.ringapp";
    private static final String OAUTH_URL = "https://oauth.ring.com/oauth/token";
    private static final String API_BASE = "https://api.ring.com";
    private static final String TICKET_URL =
            "https://prd-api-us.prd.rings.solutions/api/v1/clap/ticket/request/signalsocket";
    private static final String TICKET_URL_FALLBACK =
            "https://api.ring.com/api/v1/clap/ticket/request/signalsocket";
    private static final String SIGNALING_URL =
            "wss://api.prod.signalling.ring.devices.a2z.com:443/ws"
                    + "?api_version=4.0&auth_type=ring_solutions&client_id=ring_site-";

    private final SharedPreferences prefs;
    private final String relayBase;
    private final Listener listener;
    private final OkHttpClient http = new OkHttpClient.Builder()
            .connectTimeout(10, TimeUnit.SECONDS)
            .readTimeout(0, TimeUnit.MILLISECONDS) // WebSocket: no read timeout
            .pingInterval(20, TimeUnit.SECONDS)
            .build();
    private final ScheduledExecutorService scheduler =
            Executors.newSingleThreadScheduledExecutor();

    private volatile String accessToken = "";
    private volatile long accessExpiresAt = 0;
    private volatile long sessionCreatedAt = 0;
    private volatile String state = "unpaired";
    private volatile String lastError = "";
    private volatile int sessionCount = 0;
    private volatile long liveStartedAt = 0;

    // Pairing state (nonce never leaves the TV).
    private volatile String pairNonce = "";
    private volatile long pairExpiresAt = 0;

    // Signaling session state.
    private volatile WebSocket socket;
    private volatile String dialogId = "";
    private volatile String sessionId = "";
    private volatile boolean offerSent = false;
    private volatile boolean activatePending = false;
    private volatile boolean pingQueued = false;
    private volatile boolean stopping = false;

    public RingManager(SharedPreferences prefs, String relayBase, Listener listener) {
        this.prefs = prefs;
        this.relayBase = relayBase;
        this.listener = listener;
        if (!refreshToken().isEmpty()) state = "paired";
        if (hardwareId().isEmpty()) {
            prefs.edit().putString("ring_hardware_id", UUID.randomUUID().toString()).apply();
        }
        // Signaling keep-alive: ping every 5s while a session is open
        // (sendSessionMessage no-ops when there is no socket/session).
        scheduler.scheduleAtFixedRate(new Runnable() {
            @Override public void run() { sendSessionMessage("ping", null); }
        }, 5, 5, TimeUnit.SECONDS);
    }

    // ---------- persisted values ----------
    private String refreshToken() { return prefs.getString("ring_refresh", ""); }
    private String hardwareId() { return prefs.getString("ring_hardware_id", ""); }
    private long deviceId() { return prefs.getLong("ring_device_id", 0); }
    private String deviceName() { return prefs.getString("ring_device_name", ""); }

    private String random16() {
        byte[] b = new byte[16];
        new SecureRandom().nextBytes(b);
        return Base64.encodeToString(b, 11); // URL_SAFE | NO_WRAP | NO_PADDING
    }

    // ---------- status ----------
    public String statusJson() {
        try {
            JSONObject j = new JSONObject();
            j.put("paired", !refreshToken().isEmpty());
            j.put("state", state);
            j.put("deviceName", deviceName());
            j.put("deviceId", deviceId());
            j.put("sessionCount", sessionCount);
            j.put("reconnects", Math.max(0, sessionCount - 1));
            j.put("liveAgeSec", liveStartedAt == 0 ? 0
                    : Math.max(0, (System.currentTimeMillis() - liveStartedAt) / 1000));
            j.put("lastError", lastError);
            return j.toString();
        } catch (Exception e) {
            return "{\"paired\":false,\"state\":\"error\"}";
        }
    }

    private void emitState() {
        if (listener != null) listener.onState(statusJson());
    }

    private void setState(String s, String error) {
        state = s;
        if (error != null) lastError = error;
        emitState();
    }

    // ---------- HTTP ----------
    private static class HttpResult {
        int status; String body; byte[] bytes;
    }

    private HttpResult http(String url, String method, String jsonBody,
                            boolean auth, boolean binary) throws Exception {
        HttpsURLConnection c = (HttpsURLConnection) new URL(url).openConnection();
        c.setInstanceFollowRedirects(false);
        c.setConnectTimeout(10000);
        c.setReadTimeout(15000);
        c.setRequestMethod(method);
        c.setRequestProperty("User-Agent", UA);
        c.setRequestProperty("hardware_id", hardwareId());
        c.setRequestProperty("X-API-LANG", "en");
        if (auth) c.setRequestProperty("Authorization", "Bearer " + accessToken());
        try {
            if (jsonBody != null) {
                c.setDoOutput(true);
                c.setRequestProperty("Content-Type", "application/json; charset=UTF-8");
                try (OutputStream o = c.getOutputStream()) {
                    o.write(jsonBody.getBytes("UTF-8"));
                }
            }
            HttpResult r = new HttpResult();
            r.status = c.getResponseCode();
            InputStream in = r.status >= 200 && r.status < 300
                    ? c.getInputStream() : c.getErrorStream();
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            if (in != null) {
                byte[] buf = new byte[8192];
                int n;
                while ((n = in.read(buf)) != -1) {
                    out.write(buf, 0, n);
                    if (out.size() > 4000000) throw new Exception("Ring response too large");
                }
            }
            r.bytes = out.toByteArray();
            r.body = binary ? "" : new String(r.bytes, "UTF-8");
            return r;
        } finally {
            c.disconnect();
        }
    }

    // ---------- OAuth ----------
    private synchronized String accessToken() throws Exception {
        if (!accessToken.isEmpty() && System.currentTimeMillis() < accessExpiresAt) {
            return accessToken;
        }
        String rt = refreshToken();
        if (rt.isEmpty()) throw new AuthException("Ring not paired");
        JSONObject body = new JSONObject();
        body.put("client_id", "ring_official_android");
        body.put("scope", "client");
        body.put("grant_type", "refresh_token");
        body.put("refresh_token", rt);
        HttpResult r = http(OAUTH_URL, "POST", body.toString(), false, false);
        if (r.status < 200 || r.status >= 300) {
            if (r.status == 400 || r.status == 401 || r.status == 403) {
                throw new AuthException("Ring sign-in expired - pair again");
            }
            throw new Exception("Ring auth HTTP " + r.status);
        }
        JSONObject j = new JSONObject(r.body);
        accessToken = j.getString("access_token");
        String rotated = j.optString("refresh_token", "");
        if (!rotated.isEmpty() && !rotated.equals(rt)) {
            // Refresh tokens rotate on every exchange: persist immediately,
            // before anything else can fail.
            prefs.edit().putString("ring_refresh", rotated).apply();
        }
        accessExpiresAt = System.currentTimeMillis()
                + 1000L * j.optInt("expires_in", 3600) - 60000;
        return accessToken;
    }

    public static class AuthException extends Exception {
        AuthException(String m) { super(m); }
    }

    private void ensureSession() {
        // Ring API session (device_model shows in Ring app Control Center).
        // Best-effort: refreshed at most every 12h, failures are non-fatal.
        if (System.currentTimeMillis() - sessionCreatedAt < 12L * 3600 * 1000) return;
        try {
            JSONObject metadata = new JSONObject();
            metadata.put("api_version", 11);
            metadata.put("device_model", "TIME FM Dashboard");
            JSONObject device = new JSONObject();
            device.put("hardware_id", hardwareId());
            device.put("metadata", metadata);
            device.put("os", "android");
            JSONObject body = new JSONObject();
            body.put("device", device);
            HttpResult r = http(API_BASE + "/clients_api/session", "POST",
                    body.toString(), true, false);
            if (r.status >= 200 && r.status < 300) {
                sessionCreatedAt = System.currentTimeMillis();
            }
        } catch (Exception ignored) {
            // Device discovery / ticket may still work without a session.
        }
    }

    // ---------- device discovery ----------
    private static class Device {
        long id; String name; boolean liveViewDisabled;
    }

    private List<Device> fetchDevices() throws Exception {
        ensureSession();
        HttpResult r = http(API_BASE + "/clients_api/ring_devices", "GET", null, true, false);
        if (r.status == 401 || r.status == 403) {
            accessToken = ""; accessExpiresAt = 0;
            throw new AuthException("Ring sign-in expired - pair again");
        }
        if (r.status < 200 || r.status >= 300) {
            throw new Exception("Ring devices HTTP " + r.status);
        }
        JSONObject root = new JSONObject(r.body);
        List<Device> out = new ArrayList<>();
        String[] groups = {"doorbots", "stickup_cams", "authorized_doorbots",
                "onvif_cameras", "intercoms"};
        for (String g : groups) {
            JSONArray arr = root.optJSONArray(g);
            if (arr == null) continue;
            for (int i = 0; i < arr.length(); i++) {
                JSONObject d = arr.optJSONObject(i);
                if (d == null) continue;
                Device dev = new Device();
                dev.id = d.optLong("id", 0);
                dev.name = d.optString("description", d.optString("name", "Ring camera"));
                JSONObject settings = d.optJSONObject("settings");
                dev.liveViewDisabled = settings != null
                        && settings.optBoolean("live_view_disabled", false);
                if (dev.id != 0) out.add(dev);
            }
        }
        return out;
    }

    /**
     * Resolve which camera to show. Returns status JSON; when ambiguous the
     * JSON carries a "devices" list for the tile picker and state="picker".
     */
    public synchronized String discover() throws Exception {
        List<Device> devices = fetchDevices();
        if (devices.isEmpty()) throw new Exception("No Ring cameras on this account");
        Device chosen = null;
        long savedId = deviceId();
        for (Device d : devices) if (d.id == savedId) chosen = d;
        if (chosen == null) {
            for (Device d : devices) {
                if ("front door".equalsIgnoreCase(d.name.trim())) { chosen = d; break; }
            }
        }
        if (chosen == null && devices.size() == 1) chosen = devices.get(0);
        if (chosen == null) {
            setState("picker", "");
            JSONObject j = new JSONObject(statusJson());
            JSONArray list = new JSONArray();
            for (Device d : devices) {
                JSONObject o = new JSONObject();
                o.put("id", d.id);
                o.put("name", d.name);
                list.put(o);
            }
            j.put("devices", list);
            return j.toString();
        }
        if (chosen.liveViewDisabled) {
            throw new Exception("Live view is turned off for " + chosen.name
                    + " in the Ring app");
        }
        prefs.edit().putLong("ring_device_id", chosen.id)
                .putString("ring_device_name", chosen.name).apply();
        setState("paired", "");
        return statusJson();
    }

    public synchronized String selectDevice(long id) throws Exception {
        List<Device> devices = fetchDevices();
        for (Device d : devices) {
            if (d.id == id) {
                prefs.edit().putLong("ring_device_id", d.id)
                        .putString("ring_device_name", d.name).apply();
                setState("paired", "");
                return statusJson();
            }
        }
        throw new Exception("That camera is no longer on the account");
    }

    // ---------- snapshot placeholder ----------
    /** Returns a data: URI JPEG for the connecting/reconnecting placeholder. */
    public String snapshotDataUri() throws Exception {
        if (deviceId() == 0) discover();
        try {
            JSONObject body = new JSONObject();
            body.put("doorbot_ids", new JSONArray().put(deviceId()));
            http(API_BASE + "/clients_api/snapshots/timestamps", "POST",
                    body.toString(), true, false);
        } catch (Exception ignored) {
            // Timestamp nudge is best-effort; image fetch may still succeed.
        }
        HttpResult r = http(API_BASE + "/clients_api/snapshots/image/" + deviceId(),
                "GET", null, true, true);
        if (r.status < 200 || r.status >= 300 || r.bytes.length == 0) {
            throw new Exception("Ring snapshot unavailable");
        }
        return "data:image/jpeg;base64,"
                + Base64.encodeToString(r.bytes, Base64.NO_WRAP);
    }

    // ---------- pairing ----------
    public String pairStart() throws Exception {
        String pairingId = random16();
        pairNonce = random16();
        pairExpiresAt = System.currentTimeMillis() + 300000;
        setState("pairing", "");
        JSONObject j = new JSONObject();
        j.put("relayBase", relayBase);
        j.put("pairingId", pairingId);
        j.put("state", pairingId + "." + pairNonce);
        return j.toString();
    }

    /**
     * Poll the relay natively for the one-time Ring handoff and finish
     * pairing. The refresh token moves relay -> native only; it never
     * enters page JS. Blocks up to the pairing window (call off UI thread).
     */
    public synchronized String pairFinish(String pairingId) throws Exception {
        String expected = pairNonce;
        long expiresAt = pairExpiresAt;
        if (expected.isEmpty() || System.currentTimeMillis() > expiresAt) {
            pairNonce = ""; pairExpiresAt = 0;
            throw new Exception("Pairing expired - try again");
        }
        if (pairingId == null || !pairingId.matches("[A-Za-z0-9_-]{22}")) {
            throw new Exception("Pairing verification failed - try again");
        }
        JSONObject handoff = null;
        while (System.currentTimeMillis() < expiresAt) {
            if (pairNonce.isEmpty()) throw new Exception("Pairing cancelled");
            try {
                HttpsURLConnection c = (HttpsURLConnection) new URL(
                        relayBase + "/ring-pair/" + pairingId).openConnection();
                c.setConnectTimeout(8000);
                c.setReadTimeout(8000);
                try {
                    int status = c.getResponseCode();
                    if (status == 200) {
                        ByteArrayOutputStream out = new ByteArrayOutputStream();
                        try (InputStream in = c.getInputStream()) {
                            byte[] buf = new byte[4096];
                            int n;
                            while ((n = in.read(buf)) != -1) out.write(buf, 0, n);
                        }
                        handoff = new JSONObject(out.toString("UTF-8"));
                        break;
                    }
                } finally {
                    c.disconnect();
                }
            } catch (Exception ignored) {
                // Transient network failure: keep polling until expiry.
            }
            Thread.sleep(2000);
        }
        pairNonce = ""; pairExpiresAt = 0;
        if (handoff == null) throw new Exception("Pairing code expired - try again");
        String token = handoff.optString("refreshToken", "");
        String nonce = handoff.optString("nonce", "");
        String hid = handoff.optString("hardwareId", "");
        if (!expected.equals(nonce)) {
            throw new Exception("Pairing verification failed - try again");
        }
        if (token.isEmpty()) throw new Exception("Ring pairing failed - try again");
        SharedPreferences.Editor e = prefs.edit().putString("ring_refresh", token);
        if (!hid.isEmpty()) e.putString("ring_hardware_id", hid);
        e.apply();
        accessToken = ""; accessExpiresAt = 0; sessionCreatedAt = 0;
        // Validate + discover right away so the tile can go live.
        return discover();
    }

    public void pairCancel() {
        pairNonce = ""; pairExpiresAt = 0;
        if (refreshToken().isEmpty()) setState("unpaired", "");
        else setState("paired", "");
    }

    public String unpair() {
        stopLive();
        prefs.edit().remove("ring_refresh").remove("ring_device_id")
                .remove("ring_device_name").apply();
        accessToken = ""; accessExpiresAt = 0;
        setState("unpaired", "");
        return statusJson();
    }

    // ---------- live signaling ----------
    private String fetchTicket() throws Exception {
        ensureSession();
        Exception last = null;
        for (String url : new String[]{TICKET_URL, TICKET_URL_FALLBACK}) {
            try {
                HttpResult r = http(url, "POST", "{}", true, false);
                if (r.status >= 200 && r.status < 300) {
                    String ticket = new JSONObject(r.body).optString("ticket", "");
                    if (!ticket.isEmpty()) return ticket;
                }
                if (r.status == 401 || r.status == 403) {
                    accessToken = ""; accessExpiresAt = 0;
                    throw new AuthException("Ring sign-in expired - pair again");
                }
                last = new Exception("Ring ticket HTTP " + r.status);
            } catch (AuthException e) {
                throw e;
            } catch (Exception e) {
                last = e;
            }
        }
        throw last != null ? last : new Exception("Ring ticket unavailable");
    }

    /**
     * Open the signaling WebSocket. Blocks until open (call off the UI
     * thread); the page then sends its SDP offer via signal().
     */
    public synchronized String liveStart() throws Exception {
        stopLiveInternal();
        if (deviceId() == 0) {
            String s = discover();
            if (deviceId() == 0) return s; // picker state
        }
        String ticket = fetchTicket();
        dialogId = UUID.randomUUID().toString();
        sessionId = "";
        offerSent = false;
        activatePending = false;
        pingQueued = false;
        stopping = false;
        final Object lock = new Object();
        final boolean[] opened = {false};
        final String[] failure = {null};
        Request request = new Request.Builder()
                .url(SIGNALING_URL + UUID.randomUUID() + "&token=" + ticket)
                .header("User-Agent", UA)
                .build();
        WebSocket ws = http.newWebSocket(request, new WebSocketListener() {
            @Override public void onOpen(WebSocket webSocket, Response response) {
                synchronized (lock) { opened[0] = true; lock.notifyAll(); }
            }
            @Override public void onMessage(WebSocket webSocket, String text) {
                handleSignalingMessage(text);
            }
            @Override public void onFailure(WebSocket webSocket, Throwable t, Response r) {
                synchronized (lock) {
                    if (!opened[0]) { failure[0] = "Ring connection failed"; lock.notifyAll(); }
                }
                if (!stopping) {
                    setState("reconnecting", "Ring connection lost");
                    forwardToPage("close", null);
                }
            }
            @Override public void onClosed(WebSocket webSocket, int code, String reason) {
                if (!stopping) {
                    setState("reconnecting", "Ring session ended");
                    forwardToPage("close", null);
                }
            }
        });
        socket = ws;
        synchronized (lock) {
            long deadline = System.currentTimeMillis() + 12000;
            while (!opened[0] && failure[0] == null) {
                long wait = deadline - System.currentTimeMillis();
                if (wait <= 0) break;
                lock.wait(wait);
            }
        }
        if (!opened[0]) {
            stopping = true;
            try { ws.close(1000, "timeout"); } catch (Exception ignored) {}
            socket = null;
            throw new Exception(failure[0] != null ? failure[0]
                    : "Ring connection timed out");
        }
        sessionCount++;
        liveStartedAt = System.currentTimeMillis();
        setState("connecting", "");
        return statusJson();
    }

    /** Page -> native: {type:"offer",sdp} | {type:"ice",candidate,mlineindex} | {type:"stop"} */
    public void signal(String json) {
        try {
            JSONObject in = new JSONObject(json);
            String type = in.optString("type", "");
            if ("offer".equals(type)) {
                JSONObject streamOptions = new JSONObject();
                streamOptions.put("audio_enabled", true);
                streamOptions.put("video_enabled", true);
                JSONObject body = new JSONObject();
                body.put("doorbot_id", deviceId());
                body.put("stream_options", streamOptions);
                body.put("sdp", in.optString("sdp", ""));
                JSONObject msg = new JSONObject();
                msg.put("method", "live_view");
                msg.put("dialog_id", dialogId);
                msg.put("body", body);
                sendRaw(msg);
                offerSent = true;
                if (activatePending) { activatePending = false; activate(); }
            } else if ("ice".equals(type)) {
                JSONObject body = new JSONObject();
                body.put("doorbot_id", deviceId());
                body.put("ice", in.optString("candidate", ""));
                body.put("mlineindex", in.optInt("mlineindex", 0));
                JSONObject msg = new JSONObject();
                msg.put("method", "ice");
                msg.put("dialog_id", dialogId);
                msg.put("body", body);
                sendRaw(msg);
            } else if ("stop".equals(type)) {
                stopLive();
            }
        } catch (Exception e) {
            lastError = "Ring signaling error";
        }
    }

    private void handleSignalingMessage(String text) {
        try {
            JSONObject msg = new JSONObject(text);
            String method = msg.optString("method", "");
            JSONObject body = msg.optJSONObject("body");
            if (body == null) body = new JSONObject();
            long doorbot = body.optLong("doorbot_id", deviceId());
            if (doorbot != 0 && doorbot != deviceId()) return; // other camera
            String sid = body.optString("session_id", "");
            if (!sid.isEmpty()) {
                if (sessionId.isEmpty()) {
                    sessionId = sid;
                    if (pingQueued) { pingQueued = false; sendSessionMessage("ping", null); }
                    if (activatePending && offerSent) {
                        activatePending = false; activate();
                    }
                } else if (!sid.equals(sessionId)) {
                    return; // other session
                }
            }
            switch (method) {
                case "sdp":
                    forwardToPage("sdp", body);
                    // activate_session extends past the ~70s default limit.
                    if (offerSent && !sessionId.isEmpty()) activate();
                    else activatePending = true;
                    setState("live", "");
                    break;
                case "ice":
                case "notification":
                case "camera_started":
                case "stream_info":
                    forwardToPage(method, body);
                    break;
                case "close":
                    if (!stopping) {
                        setState("reconnecting", "Ring session ended");
                        forwardToPage("close", body);
                    }
                    break;
                default:
                    break; // session_created/started/pong: handled above
            }
        } catch (Exception ignored) {
            // Malformed signaling frame: ignore, watchdog will recover.
        }
    }

    private void activate() {
        sendSessionMessage("activate_session", null);
        try {
            JSONObject opts = new JSONObject();
            opts.put("audio_enabled", true);
            opts.put("video_enabled", true);
            sendSessionMessage("stream_options", opts);
        } catch (Exception ignored) {}
    }

    private void sendSessionMessage(String method, JSONObject extra) {
        if (socket == null || stopping) return;
        if (sessionId.isEmpty()) {
            if ("ping".equals(method)) pingQueued = true;
            if ("activate_session".equals(method)) activatePending = true;
            return;
        }
        try {
            JSONObject body = extra != null ? extra : new JSONObject();
            body.put("doorbot_id", deviceId());
            body.put("session_id", sessionId);
            JSONObject msg = new JSONObject();
            msg.put("method", method);
            msg.put("dialog_id", dialogId);
            msg.put("body", body);
            sendRaw(msg);
        } catch (Exception ignored) {}
    }

    private void sendRaw(JSONObject msg) {
        WebSocket ws = socket;
        if (ws != null && !stopping) ws.send(msg.toString());
    }

    /** Forward only what the page needs; never token/ticket. */
    private void forwardToPage(String method, JSONObject body) {
        if (listener == null) return;
        try {
            JSONObject out = new JSONObject();
            out.put("method", method);
            JSONObject b = new JSONObject();
            if (body != null) {
                String[] keep = {"sdp", "ice", "mlineindex", "text"};
                for (String k : keep) {
                    if (body.has(k)) b.put(k, body.opt(k));
                }
            }
            out.put("body", b);
            listener.onSignal(out.toString());
        } catch (Exception ignored) {}
    }

    public synchronized void stopLive() {
        stopLiveInternal();
        if (!refreshToken().isEmpty() && !"unpaired".equals(state)) {
            setState("paired", lastError);
        }
        liveStartedAt = 0;
    }

    private void stopLiveInternal() {
        stopping = true;
        WebSocket ws = socket;
        socket = null;
        if (ws != null) {
            try {
                JSONObject msg = new JSONObject();
                msg.put("method", "close");
                msg.put("reason", new JSONObject().put("code", 0).put("text", ""));
                ws.send(msg.toString());
            } catch (Exception ignored) {}
            try { ws.close(1000, "stop"); } catch (Exception ignored) {}
        }
        sessionId = "";
        offerSent = false;
        activatePending = false;
        pingQueued = false;
    }

    public void shutdown() {
        stopLiveInternal();
        scheduler.shutdownNow();
        http.dispatcher().executorService().shutdown();
    }
}

package com.timefm.tv;
import android.app.Activity;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.view.KeyEvent;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.webkit.WebResourceRequest;
import android.content.Intent;
import android.net.Uri;
import android.view.WindowManager;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
public class MainActivity extends Activity {
 private static final String CID="b9664613a07c4969985249ce733285d1";
 // ===== Spotify QR pairing relay - SET BEFORE COMMITTING =====
 // Kevin deploys relay/worker.js to Cloudflare and registers
 // RELAY_BASE + "/callback" as a Redirect URI in the Spotify developer
 // dashboard; then replace this placeholder with the real worker URL
 // (no trailing slash), e.g. "https://time-fm-pairing.<subdomain>.workers.dev".
 private static final String RELAY_BASE="https://time-fm.kevin-serrano22.workers.dev";
 private static final String REDIRECT=RELAY_BASE+"/callback";
 private volatile String access="",refresh=""; private volatile long expires=0;
 private WebView webView;
 // All network work runs on this executor so the dashboard's JavaScript thread
 // (clock, ticker, focus navigation) is never blocked by an HTTP request.
 private final ExecutorService network=Executors.newFixedThreadPool(4);
 private final Handler main=new Handler(Looper.getMainLooper());
 private String enc(String s)throws Exception{return java.net.URLEncoder.encode(s,"UTF-8");}
 private String random(){byte[] b=new byte[32];new java.security.SecureRandom().nextBytes(b);return android.util.Base64.encodeToString(b,11);}
 private String request(String url,String method,String body,String token)throws Exception{
 javax.net.ssl.HttpsURLConnection c=(javax.net.ssl.HttpsURLConnection)new java.net.URL(url).openConnection();c.setInstanceFollowRedirects(false);c.setConnectTimeout(8000);c.setReadTimeout(8000);c.setRequestMethod(method);
 try{if(token!=null)c.setRequestProperty("Authorization","Bearer "+token);if(body!=null){c.setDoOutput(true);c.setRequestProperty("Content-Type","application/x-www-form-urlencoded");try(java.io.OutputStream o=c.getOutputStream()){o.write(body.getBytes("UTF-8"));}}
 int status=c.getResponseCode();if(status==204)return "{}";if(status<200||status>=300)throw new Exception("HTTP "+status);
 try(java.io.InputStream i=c.getInputStream();java.io.ByteArrayOutputStream o=new java.io.ByteArrayOutputStream()){byte[] b=new byte[4096];int n;while((n=i.read(b))!=-1){o.write(b,0,n);if(o.size()>2000000)throw new Exception("Response too large");}return o.toString("UTF-8");}}finally{c.disconnect();}}
 private synchronized void tokens(String body)throws Exception{org.json.JSONObject j=new org.json.JSONObject(request("https://accounts.spotify.com/api/token","POST",body,null));access=j.getString("access_token");refresh=j.optString("refresh_token",refresh);expires=System.currentTimeMillis()+1000L*j.optInt("expires_in",3600)-60000;getPreferences(0).edit().putString("refresh",refresh).apply();}
 private volatile String loginStatus="Connect Spotify";
 private RingManager ring;
 // QR pairing state. The PKCE verifier and the state nonce never leave the
 // TV; the relay only ever holds the one-time authorization code.
 private volatile String pairVerifier="",pairNonce="";private volatile long pairExpires=0;
 private String random16(){byte[] b=new byte[16];new java.security.SecureRandom().nextBytes(b);return android.util.Base64.encodeToString(b,11);}
 // Start a pairing attempt: fresh verifier/challenge + pairingId/nonce.
 // Returns JSON for the dashboard to build the QR authorize URL and poll
 // the relay. State format (relay contract): pairingId + "." + nonce,
 // each 22 chars of base64url (16 random bytes).
 private String pairingStart()throws Exception{
 String verifier=random(),pairingId=random16(),nonce=random16();
 String challenge=android.util.Base64.encodeToString(java.security.MessageDigest.getInstance("SHA-256").digest(verifier.getBytes("UTF-8")),11);
 pairVerifier=verifier;pairNonce=nonce;pairExpires=System.currentTimeMillis()+300000;
 loginStatus="Scan the QR code with your phone";
 org.json.JSONObject j=new org.json.JSONObject();
 j.put("clientId",CID);j.put("redirectUri",REDIRECT);j.put("relayBase",RELAY_BASE);
 j.put("pairingId",pairingId);j.put("state",pairingId+"."+nonce);j.put("challenge",challenge);
 j.put("scope","user-read-playback-state user-read-currently-playing user-modify-playback-state");
 return j.toString();}
 // Finish pairing with the code relayed from the phone. Validates the
 // nonce and expiry, exchanges code + verifier directly with Spotify,
 // and clears the pairing state (single-use) either way.
 private synchronized String pairingFinish(String json)throws Exception{
 org.json.JSONObject in=new org.json.JSONObject(json);
 String code=in.optString("code",""),nonce=in.optString("nonce","");
 String verifier=pairVerifier,expectedNonce=pairNonce;long expiresAt=pairExpires;
 pairVerifier="";pairNonce="";pairExpires=0;
 if(verifier.isEmpty()||expectedNonce.isEmpty())throw new Exception("Pairing expired - try again");
 if(System.currentTimeMillis()>expiresAt)throw new Exception("Pairing expired - try again");
 if(!expectedNonce.equals(nonce))throw new Exception("Pairing verification failed - try again");
 if(code.isEmpty())throw new Exception("Authorization denied");
 tokens("grant_type=authorization_code&client_id="+CID+"&redirect_uri="+enc(REDIRECT)+"&code_verifier="+enc(verifier)+"&code="+enc(code));
 loginStatus="Connected";
 return "{\"connected\":true}";}
 private void pairingCancel(){pairVerifier="";pairNonce="";pairExpires=0;
 if(refresh.isEmpty())loginStatus="Connect Spotify";}
 private synchronized String player(String action){try{if(refresh.isEmpty())return "{\"error\":\"Connect Spotify\"}";if(System.currentTimeMillis()>=expires)tokens("grant_type=refresh_token&client_id="+CID+"&refresh_token="+enc(refresh));String base="https://api.spotify.com/v1/me/player";switch(action){case "state":return request(base,"GET",null,access);case "play":case "pause":return request(base+"/"+action,"PUT",null,access);case "next":case "previous":return request(base+"/"+action,"POST",null,access);default:return "{}";}}catch(Exception e){return "{\"error\":\"Spotify request failed\"}";}}
 // Native data fetch, restricted to approved API domains. Runs on the network
 // executor; throws with a readable message on any failure.
 private String fetchData(String url)throws Exception{
 java.net.URL u=new java.net.URL(url);String h=u.getHost();
 if(!"https".equals(u.getProtocol())||(!"api.adsb.lol".equals(h)&&!"opendata.adsb.fi".equals(h)&&!"api.adsbdb.com".equals(h)&&!"feeds.npr.org".equals(h)&&!"www.wthr.com".equals(h)))throw new Exception("Blocked: domain not approved");
 javax.net.ssl.HttpsURLConnection c=(javax.net.ssl.HttpsURLConnection)u.openConnection();c.setInstanceFollowRedirects(false);c.setConnectTimeout(8000);c.setReadTimeout(8000);c.setRequestProperty("User-Agent","KANKAN Dashboard/3.0");
 try{int status=c.getResponseCode();if(status<200||status>=300)throw new Exception("Feed returned HTTP "+status);
 try(java.io.InputStream in=c.getInputStream();java.io.ByteArrayOutputStream out=new java.io.ByteArrayOutputStream()){byte[] b=new byte[4096];int n;while((n=in.read(b))!=-1){out.write(b,0,n);if(out.size()>2000000)throw new Exception("Feed response too large");}return out.toString("UTF-8");}}finally{c.disconnect();}}
 // Deliver an async bridge result to the page: window.__kankanCallback(id, ok, payload)
 private void deliver(String callbackId,boolean ok,String payload){
 if(callbackId==null)return;
 String js="window.__kankanCallback&&window.__kankanCallback("+org.json.JSONObject.quote(callbackId)+","+ok+","+org.json.JSONObject.quote(payload==null?"":payload)+")";
 main.post(()->{if(webView!=null)webView.evaluateJavascript(js,null);});}
 private void ringEvent(String fn,String json){
 String js="window."+fn+"&&window."+fn+"("+org.json.JSONObject.quote(json==null?"{}":json)+")";
 main.post(()->{if(webView!=null)webView.evaluateJavascript(js,null);});}
 @Override public void onCreate(Bundle b){super.onCreate(b);refresh=getPreferences(0).getString("refresh","");
 ring=new RingManager(getPreferences(0),RELAY_BASE,new RingManager.Listener(){
  public void onSignal(String json){ringEvent("__kankanRingSignal",json);}
  public void onState(String json){ringEvent("__kankanRingState",json);}});
 if(!refresh.isEmpty())loginStatus="Connected";
 getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
 getWindow().getDecorView().setSystemUiVisibility(5894);
 WebView w=new WebView(this);webView=w;w.getSettings().setJavaScriptEnabled(true);w.getSettings().setDomStorageEnabled(true);w.getSettings().setDefaultTextEncodingName("UTF-8");w.getSettings().setMediaPlaybackRequiresUserGesture(false);
 w.setFocusable(true);w.setFocusableInTouchMode(true);
 w.setWebViewClient(new WebViewClient(){@Override public boolean shouldOverrideUrlLoading(WebView v, WebResourceRequest r){if("https".equals(r.getUrl().getScheme()) && "open.spotify.com".equals(r.getUrl().getHost())){try{startActivity(new Intent(Intent.ACTION_VIEW,r.getUrl()));}catch(Exception e){android.widget.Toast.makeText(MainActivity.this,"Open Spotify on your TV to search for this song",1).show();}return true;}return true;}});
 w.addJavascriptInterface(new Object(){
 @android.webkit.JavascriptInterface public String status(){return loginStatus;}
 // QR pairing: async like the rest of the bridge; results arrive via
 // window.__kankanCallback. The old external-browser login is gone.
 @android.webkit.JavascriptInterface public void pairingStart(String callbackId){
 network.execute(()->{try{deliver(callbackId,true,MainActivity.this.pairingStart());}
 catch(Exception e){deliver(callbackId,false,"Could not start pairing - try again");}});}
 @android.webkit.JavascriptInterface public void pairingFinish(String json,String callbackId){
 network.execute(()->{try{deliver(callbackId,true,MainActivity.this.pairingFinish(json));}
 catch(Exception e){deliver(callbackId,false,e.getMessage()==null?"Pairing failed - try again":e.getMessage());}});}
 @android.webkit.JavascriptInterface public void pairingCancel(){MainActivity.this.pairingCancel();}
 // Async: returns immediately; result arrives via window.__kankanCallback.
 @android.webkit.JavascriptInterface public void spotifyAsync(String action,String callbackId){
 network.execute(()->deliver(callbackId,true,player(action)));}
 @android.webkit.JavascriptInterface public void dataAsync(String url,String callbackId){
 network.execute(()->{try{deliver(callbackId,true,fetchData(url));}
 catch(Exception e){deliver(callbackId,false,e.getMessage()==null?"Feed unavailable":e.getMessage());}});}
 // Ring Front Door (v1.5): token/ticket stay native; page gets SDP/ICE only.
 @android.webkit.JavascriptInterface public void ringStatus(String callbackId){
 network.execute(()->deliver(callbackId,true,ring.statusJson()));}
 @android.webkit.JavascriptInterface public void ringPairStart(String callbackId){
 network.execute(()->{try{deliver(callbackId,true,ring.pairStart());}
 catch(Exception e){deliver(callbackId,false,"Could not start Ring pairing - try again");}});}
 @android.webkit.JavascriptInterface public void ringPairFinish(String json,String callbackId){
 network.execute(()->{try{deliver(callbackId,true,ring.pairFinish(json));}
 catch(Exception e){deliver(callbackId,false,e.getMessage()==null?"Ring pairing failed - try again":e.getMessage());}});}
 @android.webkit.JavascriptInterface public void ringPairCancel(){ring.pairCancel();}
 @android.webkit.JavascriptInterface public void ringLiveStart(String callbackId){
 network.execute(()->{try{deliver(callbackId,true,ring.liveStart());}
 catch(RingManager.AuthException e){deliver(callbackId,false,"AUTH: "+e.getMessage());}
 catch(Exception e){deliver(callbackId,false,e.getMessage()==null?"Ring live view failed":e.getMessage());}});}
 @android.webkit.JavascriptInterface public void ringSignal(String json){ring.signal(json);}
 @android.webkit.JavascriptInterface public void ringSnapshot(String callbackId){
 network.execute(()->{try{deliver(callbackId,true,ring.snapshotDataUri());}
 catch(Exception e){deliver(callbackId,false,e.getMessage()==null?"Ring snapshot unavailable":e.getMessage());}});}
 @android.webkit.JavascriptInterface public void ringSelectDevice(String id,String callbackId){
 network.execute(()->{try{deliver(callbackId,true,ring.selectDevice(Long.parseLong(id)));}
 catch(Exception e){deliver(callbackId,false,e.getMessage()==null?"Could not select camera":e.getMessage());}});}
 @android.webkit.JavascriptInterface public void ringUnpair(String callbackId){
 network.execute(()->deliver(callbackId,true,ring.unpair()));}
 },"KankanData");
 setContentView(w);w.loadUrl("file:///android_asset/index.html");w.requestFocus();
 }
 @Override public boolean onKeyDown(int keyCode,KeyEvent event){
 // TCL remote: Menu/Info toggles the diagnostics screen.
 if(keyCode==KeyEvent.KEYCODE_MENU||keyCode==KeyEvent.KEYCODE_INFO){
 if(webView!=null)webView.evaluateJavascript("window.__kankanToggleDiagnostics&&window.__kankanToggleDiagnostics()",null);
 return true;}
 // Back closes diagnostics if it is open; otherwise default behavior (exit).
 if(keyCode==KeyEvent.KEYCODE_BACK&&webView!=null){
 webView.evaluateJavascript("window.__kankanBack?window.__kankanBack():false",value->{
 if(!"true".equals(value))finish();});
 return true;}
 return super.onKeyDown(keyCode,event);}
 @Override public void onPause(){if(ring!=null)ring.stopLive();super.onPause();}
 @Override public void onDestroy(){if(ring!=null)ring.shutdown();network.shutdownNow();super.onDestroy();}
}

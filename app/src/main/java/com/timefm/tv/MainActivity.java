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
 private static final String CID="b9664613a07c4969985249ce733285d1", REDIRECT="http://127.0.0.1:8888/callback";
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
 private volatile String loginStatus="Connect Spotify";private volatile boolean logging=false;
 private void login(){if(logging)return;logging=true;new Thread(()->{try(java.net.ServerSocket server=new java.net.ServerSocket(8888,1,java.net.InetAddress.getByName("127.0.0.1"))){server.setSoTimeout(180000);String verifier=random(),state=random();String challenge=android.util.Base64.encodeToString(java.security.MessageDigest.getInstance("SHA-256").digest(verifier.getBytes("UTF-8")),11);
 String url="https://accounts.spotify.com/authorize?client_id="+CID+"&response_type=code&redirect_uri="+enc(REDIRECT)+"&code_challenge_method=S256&code_challenge="+challenge+"&state="+state+"&scope="+enc("user-read-playback-state user-read-currently-playing user-modify-playback-state");
 loginStatus="Finish login in TV browser";runOnUiThread(()->{try{startActivity(new Intent(Intent.ACTION_VIEW,Uri.parse(url)));}catch(Exception e){loginStatus="No browser available";}});
 try(java.net.Socket socket=server.accept()){socket.setSoTimeout(10000);java.io.BufferedReader reader=new java.io.BufferedReader(new java.io.InputStreamReader(socket.getInputStream()));String line=reader.readLine();if(line==null||!line.startsWith("GET /callback?"))throw new Exception("Invalid callback");Uri u=Uri.parse("http://127.0.0.1:8888"+line.split(" ")[1]);if(!state.equals(u.getQueryParameter("state"))||u.getQueryParameter("code")==null)throw new Exception("Authorization denied");tokens("grant_type=authorization_code&client_id="+CID+"&redirect_uri="+enc(REDIRECT)+"&code_verifier="+enc(verifier)+"&code="+enc(u.getQueryParameter("code")));byte[] msg="Spotify connected. Return to KANKAN.".getBytes("UTF-8");socket.getOutputStream().write(("HTTP/1.1 200 OK\r\nContent-Type: text/plain\r\nContent-Length: "+msg.length+"\r\nConnection: close\r\n\r\n").getBytes("UTF-8"));socket.getOutputStream().write(msg);loginStatus="Connected";}
 }catch(Exception e){loginStatus="Login failed; try again";}finally{logging=false;}}).start();}
 private synchronized String player(String action){try{if(refresh.isEmpty())return "{\"error\":\"Connect Spotify\"}";if(System.currentTimeMillis()>=expires)tokens("grant_type=refresh_token&client_id="+CID+"&refresh_token="+enc(refresh));String base="https://api.spotify.com/v1/me/player";switch(action){case "state":return request(base,"GET",null,access);case "play":case "pause":return request(base+"/"+action,"PUT",null,access);case "next":case "previous":return request(base+"/"+action,"POST",null,access);default:return "{}";}}catch(Exception e){return "{\"error\":\"Spotify request failed\"}";}}
 // Native data fetch, restricted to approved API domains. Runs on the network
 // executor; throws with a readable message on any failure.
 private String fetchData(String url)throws Exception{
 java.net.URL u=new java.net.URL(url);String h=u.getHost();
 if(!"https".equals(u.getProtocol())||!"api.adsb.lol".equals(h))throw new Exception("Blocked: domain not approved");
 javax.net.ssl.HttpsURLConnection c=(javax.net.ssl.HttpsURLConnection)u.openConnection();c.setInstanceFollowRedirects(false);c.setConnectTimeout(8000);c.setReadTimeout(8000);c.setRequestProperty("User-Agent","KANKAN Dashboard/3.0");
 try{int status=c.getResponseCode();if(status<200||status>=300)throw new Exception("Feed returned HTTP "+status);
 try(java.io.InputStream in=c.getInputStream();java.io.ByteArrayOutputStream out=new java.io.ByteArrayOutputStream()){byte[] b=new byte[4096];int n;while((n=in.read(b))!=-1){out.write(b,0,n);if(out.size()>2000000)throw new Exception("Feed response too large");}return out.toString("UTF-8");}}finally{c.disconnect();}}
 // Deliver an async bridge result to the page: window.__kankanCallback(id, ok, payload)
 private void deliver(String callbackId,boolean ok,String payload){
 if(callbackId==null)return;
 String js="window.__kankanCallback&&window.__kankanCallback("+org.json.JSONObject.quote(callbackId)+","+ok+","+org.json.JSONObject.quote(payload==null?"":payload)+")";
 main.post(()->{if(webView!=null)webView.evaluateJavascript(js,null);});}
 @Override public void onCreate(Bundle b){super.onCreate(b);refresh=getPreferences(0).getString("refresh","");
 getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
 getWindow().getDecorView().setSystemUiVisibility(5894);
 WebView w=new WebView(this);webView=w;w.getSettings().setJavaScriptEnabled(true);w.getSettings().setDomStorageEnabled(true);
 w.setFocusable(true);w.setFocusableInTouchMode(true);
 w.setWebViewClient(new WebViewClient(){@Override public boolean shouldOverrideUrlLoading(WebView v, WebResourceRequest r){if("https".equals(r.getUrl().getScheme()) && "open.spotify.com".equals(r.getUrl().getHost())){try{startActivity(new Intent(Intent.ACTION_VIEW,r.getUrl()));}catch(Exception e){android.widget.Toast.makeText(MainActivity.this,"Open Spotify on your TV to search for this song",1).show();}return true;}return true;}});
 w.addJavascriptInterface(new Object(){
 @android.webkit.JavascriptInterface public void connect(){login();}
 @android.webkit.JavascriptInterface public String status(){return loginStatus;}
 // Async: returns immediately; result arrives via window.__kankanCallback.
 @android.webkit.JavascriptInterface public void spotifyAsync(String action,String callbackId){
 network.execute(()->deliver(callbackId,true,player(action)));}
 @android.webkit.JavascriptInterface public void dataAsync(String url,String callbackId){
 network.execute(()->{try{deliver(callbackId,true,fetchData(url));}
 catch(Exception e){deliver(callbackId,false,e.getMessage()==null?"Feed unavailable":e.getMessage());}});}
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
 @Override public void onDestroy(){network.shutdownNow();super.onDestroy();}
}

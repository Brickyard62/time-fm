package com.timefm.tv;
import android.app.Activity;
import android.os.Bundle;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.webkit.WebResourceRequest;
import android.content.Intent;
import android.net.Uri;
import android.view.WindowManager;
public class MainActivity extends Activity {
 @Override public void onCreate(Bundle b){super.onCreate(b);
 getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
 getWindow().getDecorView().setSystemUiVisibility(5894);
 WebView w=new WebView(this); w.getSettings().setJavaScriptEnabled(true); w.getSettings().setDomStorageEnabled(true);
 w.setWebViewClient(new WebViewClient(){@Override public boolean shouldOverrideUrlLoading(WebView v, WebResourceRequest r){if("https".equals(r.getUrl().getScheme()) && "open.spotify.com".equals(r.getUrl().getHost())){try{startActivity(new Intent(Intent.ACTION_VIEW,r.getUrl()));}catch(Exception e){android.widget.Toast.makeText(MainActivity.this,"Open Spotify on your TV to search for this song",1).show();}return true;}return true;}});
 w.addJavascriptInterface(new Object(){
 @android.webkit.JavascriptInterface public String data(String url){
 try { java.net.URL u=new java.net.URL(url); String h=u.getHost();
 if(!"https".equals(u.getProtocol()) || !("itunes.apple.com".equals(h)||"api.adsb.lol".equals(h)||"api.airplanes.live".equals(h))) return "";
 javax.net.ssl.HttpsURLConnection c=(javax.net.ssl.HttpsURLConnection)u.openConnection(); c.setInstanceFollowRedirects(false);c.setConnectTimeout(8000);c.setReadTimeout(8000);c.setRequestProperty("User-Agent","KANKAN Dashboard/3.0");
 try(java.io.InputStream in=c.getInputStream();java.io.ByteArrayOutputStream out=new java.io.ByteArrayOutputStream()){byte[] b=new byte[4096];int n;while((n=in.read(b))!=-1){out.write(b,0,n);if(out.size()>2000000)return "";}return out.toString("UTF-8");}finally{c.disconnect();}
 }catch(Exception e){return "";}
 }
 },"KankanData");
 setContentView(w);w.loadUrl("file:///android_asset/index.html");
 }
}
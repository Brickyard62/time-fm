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
 setContentView(w);w.loadUrl("file:///android_asset/index.html");
 }
}
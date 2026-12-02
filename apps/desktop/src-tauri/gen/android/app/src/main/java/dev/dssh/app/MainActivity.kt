package dev.dssh.app

import android.os.Bundle
import android.view.View
import android.webkit.WebView
import androidx.activity.enableEdgeToEdge
import androidx.core.graphics.Insets
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat

class MainActivity : TauriActivity() {
  private var webView: WebView? = null

  override fun onWebViewCreate(webView: WebView) {
    super.onWebViewCreate(webView)
    this.webView = webView
  }

  override fun onCreate(savedInstanceState: Bundle?) {
    enableEdgeToEdge()
    super.onCreate(savedInstanceState)

    // Resize the WebView on older Android WebViews as well as those that expose
    // keyboard overlap through visualViewport. Keep system bars outside it.
    val content = findViewById<View>(android.R.id.content)
    val systemBars = WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout()
    val ime = WindowInsetsCompat.Type.ime()
    var imeWasVisible = false
    ViewCompat.setOnApplyWindowInsetsListener(content) { view, insets ->
      val imeVisible = insets.isVisible(ime)
      if (imeWasVisible && !imeVisible) {
        val dismissedAt = System.currentTimeMillis()
        webView?.evaluateJavascript(
          "window.dispatchEvent(new CustomEvent('dssh-android-ime-hidden', { detail: $dismissedAt }));",
          null
        )
      }
      imeWasVisible = imeVisible
      val bars = insets.getInsets(systemBars)
      val keyboard = insets.getInsets(ime)
      view.setPadding(bars.left, bars.top, bars.right, maxOf(bars.bottom, keyboard.bottom))
      WindowInsetsCompat.Builder(insets)
        .setInsets(systemBars or ime, Insets.NONE)
        .build()
    }
    ViewCompat.requestApplyInsets(content)
  }
}

package dev.dssh.app

import android.os.Bundle
import android.view.View
import androidx.activity.enableEdgeToEdge
import androidx.core.graphics.Insets
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat

class MainActivity : TauriActivity() {
  override fun onCreate(savedInstanceState: Bundle?) {
    enableEdgeToEdge()
    super.onCreate(savedInstanceState)

    // Resize the WebView on older Android WebViews as well as those that expose
    // keyboard overlap through visualViewport. Keep system bars outside it.
    val content = findViewById<View>(android.R.id.content)
    val systemBars = WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout()
    val ime = WindowInsetsCompat.Type.ime()
    ViewCompat.setOnApplyWindowInsetsListener(content) { view, insets ->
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

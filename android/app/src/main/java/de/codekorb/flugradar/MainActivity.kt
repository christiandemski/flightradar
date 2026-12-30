package de.codekorb.flugradar

import android.Manifest
import android.app.Activity
import android.content.Context
import android.content.pm.PackageManager
import android.os.Bundle
import android.view.View
import android.widget.Button
import android.widget.EditText
import android.widget.TextView
import kotlinx.coroutines.MainScope
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch
import java.io.IOException

val LOCATION = arrayOf(Manifest.permission.ACCESS_FINE_LOCATION, Manifest.permission.ACCESS_COARSE_LOCATION)
fun locationAllowed(ctx: Context) = LOCATION.any { ctx.checkSelfPermission(it) == PackageManager.PERMISSION_GRANTED }

// Einrichten auf dem Handy: Server, Passwort, Standort. Die Karte selbst gibt es dort im Browser.
class MainActivity : Activity() {
    private val scope = MainScope()

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContentView(R.layout.main)
        val store = Store(this)
        val url = findViewById<EditText>(R.id.url)
        val password = findViewById<EditText>(R.id.password)
        val status = findViewById<TextView>(R.id.status)
        val save = findViewById<Button>(R.id.save)
        if (savedInstanceState == null) { url.setText(store.url); password.setText(store.password) }
        save.setOnClickListener {
            val base = serverUrl(url.text.toString())
            if (base == null) { status.text = "Bitte eine Adresse mit https:// eintragen."; return@setOnClickListener }
            url.setText(base)
            store.save(base, password.text.toString())
            save.isEnabled = false
            status.text = "Verbinde …"
            scope.launch {
                status.text = try {
                    "Verbunden. ${Server(store).favorites().size} Favoriten auf der Merkliste."
                } catch (e: IOException) { e.message }
                save.isEnabled = true
            }
        }
        findViewById<View>(R.id.location).setOnClickListener { requestPermissions(LOCATION, 0) }
    }

    override fun onResume() {
        super.onResume()
        findViewById<View>(R.id.location).visibility = if (locationAllowed(this)) View.GONE else View.VISIBLE
    }

    override fun onDestroy() { scope.cancel(); super.onDestroy() }
}

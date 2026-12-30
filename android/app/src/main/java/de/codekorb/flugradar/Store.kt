package de.codekorb.flugradar

import android.content.Context
import androidx.core.content.edit
import java.net.URI

// Zugang zum Server, gemeinsam für die Seite auf dem Handy und Android Auto
class Store(ctx: Context) {
    private val p = ctx.applicationContext.getSharedPreferences("flugradar", Context.MODE_PRIVATE)

    val url get() = p.getString("url", "").orEmpty()
    val password get() = p.getString("password", "").orEmpty()
    fun save(url: String, password: String) = p.edit { putString("url", url); putString("password", password) }
}

// Eingabe → "https://host", null wenn unbrauchbar. Ohne HTTPS ginge das Passwort offen durchs Netz.
fun serverUrl(input: String): String? {
    val s = input.trim().let { if ("://" in it) it else "https://$it" }
    val u = runCatching { URI(s) }.getOrNull() ?: return null
    return if (u.scheme.equals("https", ignoreCase = true) && u.host != null) "https://${u.host}" + (if (u.port > 0) ":${u.port}" else "") else null
}

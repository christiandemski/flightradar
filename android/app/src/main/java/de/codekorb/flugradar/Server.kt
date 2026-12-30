package de.codekorb.flugradar

import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONException
import org.json.JSONObject
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL
import java.net.URLEncoder

class LoginException(message: String) : IOException(message)

class Live(val serverTime: Double, val aircraft: List<Aircraft>)

// Abfragen an den Flugradar-Server. Verlangt er eine Anmeldung, geschieht sie von selbst mit dem gespeicherten Passwort.
class Server(private val store: Store) {
    suspend fun live(bbox: String, visible: String): Live {
        val j = call("/api/live?b=$bbox&v=$visible")
        return Live(j.getDouble("serverTime"), j.getJSONArray("aircraft").objects().map(::aircraftOf))
    }

    suspend fun details(a: Aircraft) = detailsOf(call("/api/details?hex=${enc(a.hex.orEmpty())}&cs=${enc(a.callsign.orEmpty())}"))

    suspend fun favorites(): List<Favorite> {
        val j = call("/api/favorites")
        val flights = j.getJSONArray("flights").objects()
        val list = j.getJSONArray("items").objects().map { i ->
            val q = i.getString("q")
            val date = i.str("date").orEmpty()
            val flight = flights.find { f -> date.isNotEmpty() && f.str("date") == date && listOf("q", "callsign", "reg").any { norm(f.str(it)) == norm(q) } }
            Favorite(q, i.str("note").orEmpty(), date, isDue(date, flight?.optBoolean("over")))
        }
        val due = list.filter { it.due }.map { it.q }.distinct()
        if (due.isEmpty()) return list
        val found = call("/api/watch?q=${enc(due.joinToString(","))}").getJSONArray("results").objects()
            .associate { norm(it.getString("q")) to it.optJSONObject("ac")?.let(::aircraftOf) }
        return list.map { if (it.due) it.copy(ac = found[norm(it.q)]) else it }
    }

    suspend fun addFavorite(q: String) {
        call("/api/favorites", JSONObject().put("items", JSONArray().put(JSONObject().put("q", q))))
    }

    private suspend fun call(path: String, body: JSONObject? = null): JSONObject = withContext(Dispatchers.IO) {
        var (code, text) = request(path, body)
        if (code == 401) {
            login()
            request(path, body).let { code = it.first; text = it.second }
        }
        val j = try { JSONObject(text) } catch (e: JSONException) { throw IOException("Der Server antwortet nicht wie erwartet (HTTP $code)") }
        if (code >= 400) throw IOException(j.optString("error", "HTTP $code"))
        j
    }

    private fun login() {
        val (code, text) = request("/api/login", JSONObject().put("password", store.password))
        if (code == 401) throw LoginException("Das Passwort stimmt nicht. Bitte in Flugradar auf dem Handy prüfen.")
        if (code != 200) throw IOException(runCatching { JSONObject(text).getString("error") }.getOrDefault("Anmeldung fehlgeschlagen (HTTP $code)"))
    }

    private fun request(path: String, body: JSONObject?): Pair<Int, String> {
        val base = store.url
        try {
            val c = URL(base + path).openConnection() as HttpURLConnection
            c.connectTimeout = 10_000; c.readTimeout = 15_000
            c.instanceFollowRedirects = false // das Passwort geht nur an die eingetragene Adresse
            try {
                session?.takeIf { it.first == base }?.let { c.setRequestProperty("Cookie", it.second) }
                if (body != null) {
                    c.requestMethod = "POST"; c.doOutput = true
                    c.setRequestProperty("Content-Type", "application/json")
                    c.outputStream.use { it.write(body.toString().toByteArray()) }
                }
                val code = c.responseCode
                val text = (if (code < 400) c.inputStream else c.errorStream)?.bufferedReader()?.use { it.readText() }.orEmpty()
                c.headerFields.entries.find { it.key.equals("Set-Cookie", ignoreCase = true) }?.value
                    ?.find { it.startsWith("flugradar_session=") }?.let { session = base to it.substringBefore(';') }
                return code to text
            } finally { c.disconnect() }
        } catch (e: IOException) {
            throw IOException("Keine Verbindung zum Flugradar-Server", e)
        }
    }

    private companion object {
        @Volatile var session: Pair<String, String>? = null // Adresse und Cookie
        fun enc(s: String): String = URLEncoder.encode(s, "UTF-8")
        fun JSONArray.objects() = List(length()) { getJSONObject(it) }
    }
}

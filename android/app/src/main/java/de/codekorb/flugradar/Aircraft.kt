package de.codekorb.flugradar

import org.json.JSONObject
import java.text.NumberFormat
import java.util.Locale
import kotlin.math.PI
import kotlin.math.cos
import kotlin.math.roundToInt
import kotlin.math.sin

// Flugzeug, wie es der Server liefert (/api/live, /api/watch)
data class Aircraft(
    val id: String, val hex: String?, val callsign: String?, val reg: String?, val cn: String?, val icaoType: String?, val desc: String?,
    val cls: String, val lat: Double, val lon: Double, val altFt: Double?, val onGround: Boolean, val gsKt: Double?, val track: Double?,
    val vrFpm: Double?, val squawk: String?, val emergency: String?, val military: Boolean, val posTime: Double,
) {
    val label get() = callsign ?: reg ?: cn ?: hex?.uppercase() ?: "FLARM-${id.takeLast(4).uppercase()}"
    val isEmergency get() = emergency != null || squawk in setOf("7500", "7600", "7700")
    val kindName get() = CLS_LABEL[cls] ?: "Flugobjekt"

    // Position bis zum Zeitpunkt now (Serverzeit) fortschreiben, wie extrapolate() in public/js/common.js
    fun at(now: Double): Pair<Double, Double> {
        if (onGround || gsKt == null || track == null) return lat to lon
        val km = gsKt * 1.852 * ((now - posTime) / 1000).coerceIn(0.0, 90.0) / 3600
        val t = track * PI / 180
        return lat + km * cos(t) / 110.574 to lon + km * sin(t) / (111.32 * cos(lat * PI / 180))
    }
}

fun JSONObject.str(k: String): String? = if (isNull(k)) null else optString(k).ifBlank { null }
fun JSONObject.num(k: String): Double? = if (isNull(k)) null else optDouble(k).takeIf { it.isFinite() }

fun aircraftOf(o: JSONObject) = Aircraft(
    id = o.getString("id"), hex = o.str("hex"), callsign = o.str("callsign"), reg = o.str("reg"), cn = o.str("cn"),
    icaoType = o.str("icaoType"), desc = o.str("desc"), cls = o.str("cls") ?: "plane", lat = o.getDouble("lat"), lon = o.getDouble("lon"),
    altFt = o.num("altFt"), onGround = o.optBoolean("onGround"), gsKt = o.num("gsKt"), track = o.num("track"), vrFpm = o.num("vrFpm"),
    squawk = o.str("squawk"), emergency = o.str("emergency"), military = o.optBoolean("military"), posTime = o.num("posTime") ?: 0.0)

// wie CLS_LABEL in public/js/common.js
private val CLS_LABEL = mapOf("heavy" to "Großraumflugzeug", "jet" to "Verkehrsflugzeug", "plane" to "Flugzeug", "light" to "Kleinflugzeug",
    "heli" to "Hubschrauber", "glider" to "Segelflugzeug", "balloon" to "Ballon/Luftschiff", "drone" to "Drohne", "ground" to "Bodenfahrzeug")

private fun de(n: Int) = NumberFormat.getIntegerInstance(Locale.GERMANY).format(n)
fun altText(a: Aircraft) = when {
    a.onGround -> "Am Boden"
    a.altFt == null -> "Höhe unbekannt"
    else -> "${de((a.altFt * 0.3048 / 10).roundToInt() * 10)} m"
}
fun flightText(a: Aircraft) = listOfNotNull(
    altText(a) + when { a.onGround || a.vrFpm == null -> ""; a.vrFpm >= 300 -> " ↗"; a.vrFpm <= -300 -> " ↘"; else -> "" },
    a.gsKt?.let { "${de((it * 1.852).roundToInt())} km/h" }).joinToString(" · ")

// Stammdaten und Route (/api/details)
data class Details(val airline: String?, val route: String?, val type: String?, val reg: String?)

fun detailsOf(o: JSONObject): Details {
    val r = o.optJSONObject("route")
    val a = o.optJSONObject("aircraft")
    fun place(k: String) = r?.optJSONObject(k)?.let { p -> p.str("city") ?: p.str("name") ?: p.str("iata") }
    val from = place("origin")
    val to = place("destination")
    val type = a?.str("type")
    val maker = a?.str("manufacturer")
    return Details(
        airline = r?.optJSONObject("airline")?.str("name"),
        route = if (from != null && to != null) "$from → $to" else null,
        type = if (type == null || maker == null || type.startsWith(maker.substringBefore(' '), ignoreCase = true)) type else "$maker $type",
        reg = a?.str("reg"))
}

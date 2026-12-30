package de.codekorb.flugradar

import java.time.LocalDate
import java.time.LocalDateTime
import java.time.ZoneId

fun norm(s: String?) = s.orEmpty().uppercase().filter { it in 'A'..'Z' || it in '0'..'9' }

// Eintrag der Merkliste auf dem Server; ac = das Flugzeug dazu, falls es gerade zu sehen ist
data class Favorite(val q: String, val note: String, val date: String, val due: Boolean, val ac: Aircraft? = null) {
    fun matches(a: Aircraft) = due && (ac?.id == a.id || norm(q) in listOf(a.callsign, a.reg, a.hex, a.cn).map(::norm))
}

// Ist der Eintrag jetzt aktuell? Ohne Datum immer, sonst am Abflugtag bis zum nächsten Mittag (wie isDue() in public/js/live/settings.js).
// over: ist der aufgezeichnete Flug dazu vorbei, null = nicht aufgezeichnet
fun isDue(date: String, over: Boolean?, now: LocalDateTime = LocalDateTime.now(ZoneId.systemDefault())): Boolean {
    if (date.isEmpty()) return true
    if (over != null) return !over
    val start = LocalDate.parse(date).atStartOfDay()
    return now >= start && now < start.plusHours(36)
}

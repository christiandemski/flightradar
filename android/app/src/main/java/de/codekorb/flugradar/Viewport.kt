package de.codekorb.flugradar

import java.util.Locale
import kotlin.math.PI
import kotlin.math.atan
import kotlin.math.exp
import kotlin.math.floor
import kotlin.math.ln
import kotlin.math.pow
import kotlin.math.roundToInt
import kotlin.math.tan

const val TILE = 256

// Kartenausschnitt (Web-Mercator, Weltkoordinaten 0..1). Der Mittelpunkt liegt auf dem Anker, der Mitte der nicht verdeckten Fläche.
class Viewport {
    var cx = mx(8.68); private set
    var cy = my(50.11); private set
    var zoom = 8.0; private set
    var width = 0
    var height = 0
    var density = 1f
    var anchorX = 0f
    var anchorY = 0f

    val world get() = TILE * density * 2.0.pow(zoom)

    fun screenX(lon: Double): Float {
        val d = mx(lon) - cx
        return (anchorX + (d - floor(d + 0.5)) * world).toFloat() // kürzester Weg über die Datumsgrenze
    }
    fun screenY(lat: Double) = (anchorY + (my(lat) - cy) * world).toFloat()

    fun center(lat: Double, lon: Double) = set(mx(lon), my(lat))
    fun scroll(dx: Float, dy: Float) = set(cx + dx / world, cy + dy / world)

    // um den Punkt (x, y) zoomen: was dort liegt, bleibt dort
    fun zoomBy(delta: Double, x: Float = anchorX, y: Float = anchorY) {
        val fx = cx + (x - anchorX) / world
        val fy = cy + (y - anchorY) / world
        zoom = (zoom + delta).coerceIn(MIN_ZOOM, MAX_ZOOM)
        set(fx - (x - anchorX) / world, fy - (y - anchorY) / world)
    }

    private fun set(x: Double, y: Double) { cx = x - floor(x); cy = y.coerceIn(0.0, 1.0) }

    // "s,w,n,e" für den Server, pad = Rand als Anteil der Fläche
    fun bbox(pad: Double = 0.0): String {
        val x0 = cx + (-anchorX - pad * width) / world
        val x1 = cx + (width - anchorX + pad * width) / world
        val y0 = (cy + (-anchorY - pad * height) / world).coerceIn(0.0, 1.0)
        val y1 = (cy + (height - anchorY + pad * height) / world).coerceIn(0.0, 1.0)
        return String.format(Locale.US, "%.3f,%.3f,%.3f,%.3f", latOf(y1), x0 * 360 - 180, latOf(y0), x1 * 360 - 180)
    }

    val tileZoom get() = zoom.roundToInt()

    companion object {
        const val MIN_ZOOM = 5.0 // weiter reichen die Datenquellen nicht (250 NM)
        const val MAX_ZOOM = 14.0
        fun mx(lon: Double) = (lon + 180) / 360
        fun my(lat: Double) = 0.5 - ln(tan(PI / 4 + lat.coerceIn(-85.05, 85.05) * PI / 360)) / (2 * PI)
        fun latOf(y: Double) = 360 / PI * atan(exp((0.5 - y) * 2 * PI)) - 90
    }
}

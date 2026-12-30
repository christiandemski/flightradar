package de.codekorb.flugradar.car

import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.Path
import android.graphics.Rect
import android.graphics.RectF
import android.graphics.Typeface
import androidx.core.graphics.ColorUtils
import androidx.core.graphics.PathParser
import androidx.core.graphics.withTranslation
import de.codekorb.flugradar.Aircraft
import de.codekorb.flugradar.TILE
import de.codekorb.flugradar.Viewport
import de.codekorb.flugradar.altText
import kotlin.math.floor
import kotlin.math.hypot
import kotlin.math.pow

// Zeichnet Karte, Flugzeuge und eigenen Standort. Aussehen wie die Live-Karte im Browser (public/js/live/aclayer.js).
class MapPainter(private val view: Viewport, private val tiles: Tiles) {
    private class Icon(d: String, val scale: Float, val rotate: Boolean = true) { val path: Path = PathParser.createPathFromPathData(d) }
    private class Hit(val ac: Aircraft, val x: Float, val y: Float)
    private class Item(val ac: Aircraft, val x: Float, val y: Float, val fav: Boolean, val size: Float)

    private var hits = emptyList<Hit>()
    private val bitmapPaint = Paint(Paint.FILTER_BITMAP_FLAG)
    private val fill = Paint(Paint.ANTI_ALIAS_FLAG)
    private val line = Paint(Paint.ANTI_ALIAS_FLAG).apply { style = Paint.Style.STROKE; strokeJoin = Paint.Join.ROUND }
    private val text = Paint(Paint.ANTI_ALIAS_FLAG).apply { typeface = Typeface.create("sans-serif-medium", Typeface.NORMAL) }

    fun draw(c: Canvas, aircraft: List<Aircraft>, isFav: (Aircraft) -> Boolean, selected: Aircraft?, me: Pair<Double, Double>?, now: Double, error: String?, visible: Rect) {
        val dp = view.density
        drawTiles(c)
        me?.let { (lat, lon) ->
            val x = view.screenX(lon); val y = view.screenY(lat)
            fill.color = Color.WHITE; c.drawCircle(x, y, 9 * dp, fill)
            fill.color = 0xFF2F7DF6.toInt(); c.drawCircle(x, y, 6.5f * dp, fill)
        }

        // Boden zuerst, dann nach Höhe, darüber Favoriten, ganz oben das gewählte Flugzeug
        val base = (22 + (view.zoom - 5) * 2.6).coerceAtMost(40.0).toFloat() * dp
        val list = if (selected == null) aircraft else aircraft.filter { it.id != selected.id } + selected
        val items = list.mapNotNull { a ->
            val fav = isFav(a)
            if (a.id != selected?.id && !fav && (a.onGround || a.cls == "ground")) return@mapNotNull null // wie im Browser voreingestellt
            val (lat, lon) = a.at(now)
            val x = view.screenX(lon); val y = view.screenY(lat)
            if (x < -base || y < -base || x > view.width + base || y > view.height + base) null
            else Item(a, x, y, fav, base * icon(a).scale)
        }.sortedWith(compareBy({ it.ac.id == selected?.id }, { it.fav }, { it.ac.altFt ?: 0.0 }))

        for (it in items) {
            val sel = it.ac.id == selected?.id
            if (sel || it.fav) {
                val color = if (sel) 0xFF4CC2FF.toInt() else if (tiles.dark) GOLD else 0xFFE65100.toInt() // Gold geht auf der hellen Karte unter
                fill.color = ColorUtils.setAlphaComponent(color, 60); c.drawCircle(it.x, it.y, it.size * 0.75f, fill)
                line.color = color; line.strokeWidth = 3 * dp; c.drawCircle(it.x, it.y, it.size * 0.75f, line)
            }
            val ic = icon(it.ac)
            val k = it.size / 32
            c.withTranslation(it.x, it.y) {
                if (ic.rotate) rotate((it.ac.track ?: 0.0).toFloat())
                scale(k, k)
                fill.color = if (it.ac.isEmergency) 0xFFFF4D6D.toInt() else altColor(it.ac.altFt, it.ac.onGround)
                drawPath(ic.path, fill)
                line.color = if (sel) Color.WHITE else 0xA6000000.toInt(); line.strokeWidth = 1.1f * dp / k
                drawPath(ic.path, line)
            }
        }
        hits = items.map { Hit(it.ac, it.x, it.y) }
        drawLabels(c, items, selected)

        text.textSize = 11 * dp
        label(c, "© OpenStreetMap-Mitwirkende", visible.right - 6 * dp - text.measureText("© OpenStreetMap-Mitwirkende"), visible.bottom - 6 * dp, secondary = true)
        if (error != null) drawError(c, error, visible)
    }

    // Flugzeug unter dem Finger, das nächste zuerst
    fun hit(x: Float, y: Float): Aircraft? =
        hits.minByOrNull { hypot(it.x - x, it.y - y) }?.takeIf { hypot(it.x - x, it.y - y) <= 38 * view.density }?.ac

    private fun drawTiles(c: Canvas) {
        c.drawColor(if (tiles.dark) 0xFF10151C.toInt() else 0xFFE8E4D8.toInt())
        val z = view.tileZoom
        tiles.wantedZoom = z
        val n = 1 shl z
        val size = view.world / n
        val left = view.cx * n - view.anchorX / size
        val top = view.cy * n - view.anchorY / size
        for (ty in floor(top).toInt()..floor(top + view.height / size).toInt()) {
            if (ty !in 0 until n) continue
            for (tx in floor(left).toInt()..floor(left + view.width / size).toInt()) {
                val dst = RectF(((tx - left) * size).toFloat(), ((ty - top) * size).toFloat(), ((tx + 1 - left) * size).toFloat(), ((ty + 1 - top) * size).toFloat())
                val x = tx.mod(n)
                val b = tiles.get(TileKey(z, x, ty))
                if (b != null) c.drawBitmap(b, null, dst, bitmapPaint) else drawParent(c, z, x, ty, dst)
            }
        }
    }

    // solange die Kachel lädt: Ausschnitt einer gröberen zeigen
    private fun drawParent(c: Canvas, z: Int, x: Int, y: Int, dst: RectF) {
        for (d in 1..minOf(4, z)) {
            val b = tiles.peek(TileKey(z - d, x shr d, y shr d)) ?: continue
            val s = TILE shr d
            val sx = (x and ((1 shl d) - 1)) * s
            val sy = (y and ((1 shl d) - 1)) * s
            c.drawBitmap(b, Rect(sx, sy, sx + s, sy + s), dst, bitmapPaint)
            return
        }
    }

    // Favoriten und das gewählte Flugzeug immer beschriften, andere nur wo Platz ist
    private fun drawLabels(c: Canvas, items: List<Item>, selected: Aircraft?) {
        val dp = view.density
        val placed = ArrayList<RectF>()
        val all = view.zoom >= 7 || items.size < 120
        for (it in items.asReversed()) {
            val always = it.fav || it.ac.id == selected?.id
            if (!all && !always) continue
            val l2 = if (view.zoom >= 9) listOfNotNull(altText(it.ac).takeIf { _ -> it.ac.altFt != null }, it.ac.icaoType).joinToString(" · ") else ""
            val x = it.x + it.size * 0.6f + 2 * dp
            text.textSize = 15 * dp
            val w1 = text.measureText(it.ac.label)
            text.textSize = 13 * dp
            val r = RectF(x, it.y - 13 * dp, x + maxOf(w1, text.measureText(l2)), it.y + (if (l2.isEmpty()) 4 else 20) * dp)
            if (!always && placed.any { p -> RectF.intersects(p, r) }) continue
            placed += r
            text.textSize = 15 * dp
            label(c, it.ac.label, x, it.y, color = if (it.fav) GOLD else Color.WHITE)
            if (l2.isNotEmpty()) { text.textSize = 13 * dp; label(c, l2, x, it.y + 16 * dp, secondary = true) }
        }
    }

    private fun label(c: Canvas, s: String, x: Float, y: Float, secondary: Boolean = false, color: Int = Color.WHITE) {
        text.style = Paint.Style.STROKE; text.strokeWidth = 4 * view.density; text.strokeJoin = Paint.Join.ROUND
        text.color = 0xD9050A14.toInt(); c.drawText(s, x, y, text)
        text.style = Paint.Style.FILL; text.color = if (secondary) 0xFFC9D6EA.toInt() else color; c.drawText(s, x, y, text)
    }

    private fun drawError(c: Canvas, s: String, visible: Rect) {
        val dp = view.density
        text.textSize = 17 * dp
        val w = text.measureText(s)
        val x = visible.exactCenterX() - w / 2
        val y = visible.bottom - 44 * dp
        fill.color = 0xE6B3261E.toInt()
        c.drawRoundRect(x - 16 * dp, y - 26 * dp, x + w + 16 * dp, y + 14 * dp, 12 * dp, 12 * dp, fill)
        text.style = Paint.Style.FILL; text.color = Color.WHITE
        c.drawText(s, x, y, text)
    }

    // Farbe nach Höhe wie altColor() in public/js/common.js, auf der hellen Karte dunkler
    private fun altColor(ft: Double?, ground: Boolean): Int {
        if (ground) return if (tiles.dark) 0xFF999999.toInt() else 0xFF777777.toInt()
        if (ft == null) return if (tiles.dark) 0xFF4CC2FF.toInt() else 0xFF0B65AD.toInt()
        val i = HUES.indexOfLast { it.first <= ft }.coerceIn(0, HUES.size - 2)
        val (a0, h0) = HUES[i]
        val (a1, h1) = HUES[i + 1]
        val h = h0 + ((ft - a0) / (a1 - a0)).coerceIn(0.0, 1.0).toFloat() * (h1 - h0)
        return ColorUtils.HSLToColor(if (tiles.dark) floatArrayOf(h, 0.85f, if (h > 215 && h < 290) 0.72f else 0.6f) else floatArrayOf(h, 0.8f, 0.38f))
    }

    private companion object {
        val GOLD = 0xFFFFB547.toInt()
        val HUES = listOf(0.0 to 20f, 2000.0 to 32f, 4000.0 to 43f, 6000.0 to 54f, 8000.0 to 72f, 9000.0 to 85f, 11000.0 to 140f, 20000.0 to 180f, 30000.0 to 220f, 40000.0 to 300f)

        // Symbole aus public/js/common.js (Nase nach oben, Mitte 0/0, ca. 32×32)
        const val PLANE = "M0,-14 L2,-9 L2,-3 L13,3 L13,6 L2,3.5 L1.6,9 L5,12 L5,14 L0,12.6 L-5,14 L-5,12 L-1.6,9 L-2,3.5 L-13,6 L-13,3 L-2,-3 L-2,-9 Z"
        val ICONS = mapOf(
            "heavy" to Icon(PLANE, 1.25f), "jet" to Icon(PLANE, 1.05f), "plane" to Icon(PLANE, 0.95f),
            "light" to Icon("M0,-11 L1.5,-8 L1.5,-4 L13,-3 L13,-0.5 L1.5,0 L1.2,7 L4.5,8.5 L4.5,10 L0,9.5 L-4.5,10 L-4.5,8.5 L-1.2,7 L-1.5,0 L-13,-0.5 L-13,-3 L-1.5,-4 L-1.5,-8 Z", 0.9f),
            "glider" to Icon("M0,-8 L1,-6 L1,-2.5 L16,-1.6 L16,-0.4 L1,0.2 L0.6,9 L3.5,10 L3.5,11 L0,10.7 L-3.5,11 L-3.5,10 L-0.6,9 L-1,0.2 L-16,-0.4 L-16,-1.6 L-1,-2.5 L-1,-6 Z", 0.9f),
            "heli" to Icon("M0,-7 C3,-7 3.5,-3 3.5,0 C3.5,3 2,5 1,6 L0.6,12 L3,12 L3,13.5 L-3,13.5 L-3,12 L-0.6,12 L-1,6 C-2,5 -3.5,3 -3.5,0 C-3.5,-3 -3,-7 0,-7 Z M-11,-1 L11,-1 L11,0.5 L-11,0.5 Z M-0.75,-11 L0.75,-11 L0.75,10 L-0.75,10 Z", 0.95f),
            "balloon" to Icon("M0,-11 C6,-11 8,-6 8,-3 C8,2 3,5 2,7 L-2,7 C-3,5 -8,2 -8,-3 C-8,-6 -6,-11 0,-11 Z M-2,8.5 L2,8.5 L2,11.5 L-2,11.5 Z", 0.85f, rotate = false),
            "drone" to Icon("M-2.5,-2.5 L2.5,-2.5 L2.5,2.5 L-2.5,2.5 Z M-9,-9 m-3,0 a3,3 0 1,0 6,0 a3,3 0 1,0 -6,0 M9,-9 m-3,0 a3,3 0 1,0 6,0 a3,3 0 1,0 -6,0 M-9,9 m-3,0 a3,3 0 1,0 6,0 a3,3 0 1,0 -6,0 M9,9 m-3,0 a3,3 0 1,0 6,0 a3,3 0 1,0 -6,0", 0.8f, rotate = false),
            "ground" to Icon("M-4,-6 L4,-6 L4,6 L-4,6 Z", 0.7f))
        fun icon(a: Aircraft) = ICONS[a.cls] ?: ICONS.getValue("plane")
    }
}

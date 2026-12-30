package de.codekorb.flugradar.car

import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Canvas
import android.graphics.ColorMatrix
import android.graphics.ColorMatrixColorFilter
import android.graphics.Paint
import android.util.LruCache
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL

data class TileKey(val z: Int, val x: Int, val y: Int)

// Kartenkacheln von OpenStreetMap. Auf der Platte hält sie der HttpResponseCache (RadarCarService), fertig eingefärbt der Speicher.
class Tiles(private val scope: CoroutineScope, private val onLoaded: () -> Unit) {
    private val cache = LruCache<TileKey, Bitmap>(120) // je 256 KB
    private val loading = HashSet<TileKey>()
    private val io = Dispatchers.IO.limitedParallelism(4)
    var wantedZoom = 0

    var dark = true
        set(v) { if (field != v) { field = v; cache.evictAll() } }

    fun peek(k: TileKey): Bitmap? = cache.get(k)

    fun get(k: TileKey): Bitmap? {
        cache.get(k)?.let { return it }
        if (loading.add(k)) scope.launch {
            try {
                val forDark = dark
                // inzwischen weitergezoomt: nicht mehr laden
                val b = withContext(io) { if (k.z == wantedZoom) load(k, forDark) else null }
                if (b != null && forDark == dark) { cache.put(k, b); onLoaded() }
            } catch (e: IOException) {
                // das nächste Zeichnen versucht es erneut
            } finally { loading.remove(k) }
        }
        return null
    }

    private fun load(k: TileKey, dark: Boolean): Bitmap? {
        val c = URL("https://tile.openstreetmap.org/${k.z}/${k.x}/${k.y}.png").openConnection() as HttpURLConnection
        c.connectTimeout = 10_000; c.readTimeout = 15_000
        c.setRequestProperty("User-Agent", "flightradar-display-android/1") // verlangt OpenStreetMap
        val raw = try { c.inputStream.use(BitmapFactory::decodeStream) } finally { c.disconnect() } ?: return null
        if (!dark) return raw
        val out = Bitmap.createBitmap(raw.width, raw.height, Bitmap.Config.ARGB_8888)
        Canvas(out).drawBitmap(raw, 0f, 0f, NIGHT)
        return out
    }

    private companion object {
        // wie .tl-dark in public/css/live.css: umkehren, Farbton drehen (die Farben stimmen dann wieder), abdunkeln, entsättigen
        val NIGHT = Paint().apply {
            val m = ColorMatrix(floatArrayOf(-1f, 0f, 0f, 0f, 255f, 0f, -1f, 0f, 0f, 255f, 0f, 0f, -1f, 0f, 255f, 0f, 0f, 0f, 1f, 0f))
            m.postConcat(ColorMatrix(floatArrayOf(
                -0.574f, 1.430f, 0.144f, 0f, 0f,
                0.426f, 0.430f, 0.144f, 0f, 0f,
                0.426f, 1.430f, -0.856f, 0f, 0f,
                0f, 0f, 0f, 1f, 0f)))
            m.postConcat(ColorMatrix().apply { setScale(0.75f, 0.77f, 0.82f, 1f) })
            m.postConcat(ColorMatrix().apply { setSaturation(0.45f) })
            colorFilter = ColorMatrixColorFilter(m)
        }
    }
}

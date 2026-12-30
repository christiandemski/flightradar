package de.codekorb.flugradar.car

import android.annotation.SuppressLint
import android.graphics.Canvas
import android.graphics.Rect
import android.location.Location
import android.location.LocationListener
import android.location.LocationManager
import android.view.Surface
import androidx.car.app.AppManager
import androidx.car.app.CarContext
import androidx.car.app.SurfaceCallback
import androidx.car.app.SurfaceContainer
import androidx.lifecycle.DefaultLifecycleObserver
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleOwner
import androidx.lifecycle.lifecycleScope
import de.codekorb.flugradar.Aircraft
import de.codekorb.flugradar.Details
import de.codekorb.flugradar.Favorite
import de.codekorb.flugradar.LoginException
import de.codekorb.flugradar.Server
import de.codekorb.flugradar.Store
import de.codekorb.flugradar.Viewport
import de.codekorb.flugradar.locationAllowed
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import org.json.JSONException
import java.io.IOException
import kotlin.math.ln

// Zustand der Karte: lädt Flugzeuge und Favoriten, folgt dem Standort, nimmt Gesten an und zeichnet
class Radar(private val ctx: CarContext, private val session: LifecycleOwner) : SurfaceCallback, DefaultLifecycleObserver {
    val store = Store(ctx)
    private val server = Server(store)
    private val scope = session.lifecycleScope
    val view = Viewport()
    private val tiles = Tiles(scope, ::redraw)
    private val painter = MapPainter(view, tiles)
    private var surface: Surface? = null
    private var visible = Rect()
    private var drawPending = false

    private var aircraft = emptyList<Aircraft>()
    private var clockOffset = 0.0 // Serverzeit minus Handyzeit
    private var error: String? = null
    private var me: Location? = null
    private var follow = true // Karte bleibt auf dem Standort, bis sie verschoben wird
    private var pollJob: Job? = null
    private var favJob: Job? = null

    var favorites: List<Favorite>? = null; private set // null = noch nicht geladen
    var selected: Aircraft? = null; private set
    var details: Details? = null; private set

    var onSelect: () -> Unit = {}  // ein Flugzeug wurde gewählt
    var onUpdate: () -> Unit = {}  // neue Werte zum gewählten Flugzeug

    init {
        tiles.dark = ctx.isDarkMode
        ctx.getCarService(AppManager::class.java).setSurfaceCallback(this)
        session.lifecycle.addObserver(this)
    }

    // ---------- Laden ----------
    override fun onStart(owner: LifecycleOwner) {
        startLocation()
        poll(0)
        favJob = scope.launch { while (true) { loadFavorites(); delay(45_000) } }
    }

    override fun onStop(owner: LifecycleOwner) {
        pollJob?.cancel(); favJob?.cancel()
        ctx.getSystemService(LocationManager::class.java).removeUpdates(locationListener)
    }

    private fun poll(wait: Long) {
        pollJob?.cancel()
        if (!session.lifecycle.currentState.isAtLeast(Lifecycle.State.STARTED)) return // nicht im Hintergrund laden
        pollJob = scope.launch {
            delay(wait)
            while (true) {
                if (store.url.isNotEmpty() && view.width > 0) {
                    try {
                        val live = server.live(view.bbox(0.25), view.bbox())
                        clockOffset = live.serverTime - System.currentTimeMillis()
                        aircraft = live.aircraft
                        selected?.let { s -> aircraft.find { it.id == s.id }?.let { selected = it; onUpdate() } }
                        error = null
                    } catch (e: LoginException) {
                        // nicht weiter probieren, sonst sperrt der Server die Anmeldung; beim nächsten Öffnen geht es weiter
                        error = e.message; redraw(); return@launch
                    } catch (e: IOException) { error = e.message
                    } catch (e: JSONException) { error = "Unerwartete Antwort vom Flugradar-Server" }
                    redraw()
                }
                delay(5_000)
            }
        }
    }

    private suspend fun loadFavorites() {
        if (store.url.isEmpty()) return
        try { favorites = server.favorites(); redraw() } catch (e: IOException) { /* die Karte zeigt den Fehler schon */ } catch (e: JSONException) { }
    }

    fun favoriteOf(a: Aircraft) = favorites?.find { it.matches(a) }

    suspend fun addFavorite(a: Aircraft) {
        server.addFavorite(a.callsign ?: a.reg ?: a.hex ?: throw IOException("Dieses Flugzeug hat keine Kennung"))
        loadFavorites()
    }

    // ---------- Auswahl ----------
    fun select(a: Aircraft?) {
        if (a?.id != selected?.id) details = null
        selected = a
        redraw()
        if (a == null) return
        onSelect()
        scope.launch {
            val d = try { server.details(a) } catch (e: IOException) { return@launch } catch (e: JSONException) { return@launch }
            if (selected?.id == a.id) { details = d; onUpdate() }
        }
    }

    fun show(a: Aircraft) { follow = false; view.center(a.lat, a.lon); select(a); poll(0) }

    // ---------- Karte bewegen ----------
    fun zoom(delta: Double) { view.zoomBy(delta); moved() }

    // false, wenn kein Standort bekannt ist
    fun recenter(): Boolean {
        follow = true
        if (me == null) startLocation() // vielleicht inzwischen auf dem Handy erlaubt
        val l = me ?: return false
        view.center(l.latitude, l.longitude); moved()
        return true
    }

    private fun moved() { redraw(); poll(400) }

    override fun onScroll(distanceX: Float, distanceY: Float) { follow = false; view.scroll(distanceX, distanceY); moved() }

    override fun onScale(focusX: Float, focusY: Float, scaleFactor: Float) {
        if (scaleFactor <= 0) return
        val known = focusX >= 0 && focusY >= 0
        view.zoomBy(ln(scaleFactor.toDouble()) / ln(2.0), if (known) focusX else view.anchorX, if (known) focusY else view.anchorY)
        moved()
    }

    override fun onClick(x: Float, y: Float) { painter.hit(x, y)?.let(::select) }

    // ---------- Standort ----------
    private val locationListener = LocationListener { l ->
        me = l
        if (follow) view.center(l.latitude, l.longitude)
        redraw()
    }

    @SuppressLint("MissingPermission")
    private fun startLocation() {
        if (!locationAllowed(ctx)) return
        val lm = ctx.getSystemService(LocationManager::class.java)
        val providers = listOf(LocationManager.FUSED_PROVIDER, LocationManager.GPS_PROVIDER, LocationManager.NETWORK_PROVIDER).filter { it in lm.getProviders(true) }
        providers.mapNotNull { lm.getLastKnownLocation(it) }.maxByOrNull { it.time }?.let(locationListener::onLocationChanged)
        providers.firstOrNull()?.let { lm.requestLocationUpdates(it, 5_000, 20f, locationListener, ctx.mainLooper) }
    }

    // ---------- Fläche ----------
    override fun onSurfaceAvailable(container: SurfaceContainer) {
        surface?.release() // verlangt die Car App Library
        surface = container.surface
        resize(container.width, container.height, container.dpi / 160f)
        poll(0)
    }

    fun resize(width: Int, height: Int, density: Float) {
        view.width = width; view.height = height; view.density = density.coerceAtLeast(0.75f)
        val all = Rect(0, 0, width, height)
        onVisibleAreaChanged(all); onStableAreaChanged(all)
    }

    override fun onVisibleAreaChanged(area: Rect) {
        if (area.isEmpty) return
        visible = Rect(area)
        redraw()
    }

    // Mitte der Karte ist die Mitte der stabilen Fläche: Die sichtbare ändert sich schon, wenn Android Auto bei einer
    // Berührung die Knöpfe einblendet. Die Karte rutschte dann unter dem Finger weg und der Tipp traf daneben.
    override fun onStableAreaChanged(area: Rect) {
        if (area.isEmpty) return
        view.anchorX = area.exactCenterX(); view.anchorY = area.exactCenterY()
        redraw()
    }

    override fun onSurfaceDestroyed(container: SurfaceContainer) { surface?.release(); surface = null }

    fun setDark(dark: Boolean) { tiles.dark = dark; redraw() }

    // Mehrere Änderungen kurz nacheinander ergeben ein Bild. Nicht über den Choreographer: Samsung hält ihn an,
    // sobald das Handy-Display aus ist, und die Karte im Auto friert ein.
    fun redraw() {
        if (drawPending || surface == null) return
        drawPending = true
        scope.launch {
            delay(16)
            drawPending = false
            val s = surface?.takeIf { it.isValid } ?: return@launch
            val c = try { s.lockCanvas(null) } catch (e: IllegalArgumentException) { return@launch } catch (e: IllegalStateException) { return@launch }
            try { draw(c) } finally { s.unlockCanvasAndPost(c) }
        }
    }

    fun draw(c: Canvas) = painter.draw(c, aircraft, { favoriteOf(it) != null }, selected, me?.let { it.latitude to it.longitude },
        System.currentTimeMillis() + clockOffset, error, visible)
}

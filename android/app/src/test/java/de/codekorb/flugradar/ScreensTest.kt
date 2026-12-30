package de.codekorb.flugradar

import android.content.Intent
import android.graphics.Rect
import androidx.car.app.ScreenManager
import androidx.car.app.model.MessageTemplate
import androidx.car.app.model.PaneTemplate
import androidx.car.app.navigation.model.MapWithContentTemplate
import androidx.car.app.navigation.model.NavigationTemplate
import androidx.car.app.testing.ScreenController
import androidx.car.app.testing.SessionController
import androidx.car.app.testing.TestCarContext
import androidx.lifecycle.Lifecycle
import de.codekorb.flugradar.car.DetailScreen
import de.codekorb.flugradar.car.FavoritesScreen
import de.codekorb.flugradar.car.RadarSession
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config

// Die Vorlagen der Car App Library prüfen ihre Regeln beim Bauen: ein Verstoß wäre im Auto ein Absturz
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class ScreensTest {
    private val app = RuntimeEnvironment.getApplication()
    private val ctx = TestCarContext.createCarContext(app)
    private val session = RadarSession()
    private val screens get() = ctx.getCarService(ScreenManager::class.java)
    private val plane = JSONObject("""{"id":"3c6444","hex":"3c6444","callsign":"DLH400","reg":null,"lat":50.0,"lon":8.0,"altFt":35000,"cls":"heavy","posTime":1}""")

    private fun start() { SessionController(session, ctx, Intent()).moveToState(Lifecycle.State.STARTED) }

    @Test fun withoutServerShowsHint() {
        start()
        assertTrue(screens.top.onGetTemplate() is MessageTemplate)
    }

    @Test fun selectingAPlaneKeepsTheSameTemplateShape() {
        Store(app).save("https://radar.invalid", "")
        start()
        assertTrue(screens.top.onGetTemplate() is NavigationTemplate)
        session.radar.select(aircraftOf(plane))
        val titles = { ((screens.top.onGetTemplate() as MapWithContentTemplate).contentTemplate as PaneTemplate).pane.rows.map { it.title!!.toString() } }
        val first = titles()
        session.radar.select(aircraftOf(JSONObject("""{"id":"ogn-1a2b","lat":50.1,"lon":8.1,"cls":"glider"}""")))
        assertTrue(screens.top is DetailScreen)
        assertEquals(2, screens.stackSize)
        assertEquals(first, titles())
    }

    @Test fun closingDetailsDeselects() {
        start()
        session.radar.select(aircraftOf(plane))
        ScreenController(DetailScreen(ctx, session.radar)).moveToState(Lifecycle.State.STARTED).moveToState(Lifecycle.State.DESTROYED)
        assertNull(session.radar.selected)
    }

    @Test fun buttonsAppearingDoNotMoveTheMap() {
        start()
        session.radar.resize(1000, 600, 1f)
        val x = session.radar.view.screenX(8.0)
        session.radar.onVisibleAreaChanged(Rect(0, 80, 880, 600))
        assertEquals(x, session.radar.view.screenX(8.0), 0f)
        session.radar.onStableAreaChanged(Rect(400, 0, 1000, 600)) // Details daneben
        assertEquals(x + 200, session.radar.view.screenX(8.0), 0.01f)
    }

    @Test fun favoritesScreenBuilds() {
        start()
        FavoritesScreen(ctx, session.radar).onGetTemplate()
    }
}

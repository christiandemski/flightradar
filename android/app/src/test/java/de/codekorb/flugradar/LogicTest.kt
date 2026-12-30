package de.codekorb.flugradar

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.time.LocalDateTime

class LogicTest {
    private fun view() = Viewport().apply { width = 1000; height = 600; anchorX = 600f; anchorY = 300f; center(50.0, 8.0) }

    @Test fun centerLiesOnAnchor() {
        val v = view()
        assertEquals(600f, v.screenX(8.0), 0.01f)
        assertEquals(300f, v.screenY(50.0), 0.01f)
        assertTrue(v.screenY(51.0) < 300f) // Norden ist oben
    }

    @Test fun zoomKeepsPointUnderFinger() {
        val v = view()
        val x = v.screenX(8.7); val y = v.screenY(50.4)
        v.zoomBy(1.5, x, y)
        assertEquals(x, v.screenX(8.7), 0.05f)
        assertEquals(y, v.screenY(50.4), 0.05f)
        v.zoomBy(99.0)
        assertEquals(Viewport.MAX_ZOOM, v.zoom, 0.0)
    }

    @Test fun bboxAndDateLine() {
        val v = view()
        val (s, w, n, e) = v.bbox().split(",").map { it.toDouble() }
        assertTrue(s < 50 && n > 50 && w < 8 && e > 8)
        assertTrue(8 - w > e - 8) // Anker rechts der Mitte
        v.center(50.0, 179.9)
        assertTrue(v.screenX(-179.9) > 600f && v.screenX(-179.9) < 1000f)
    }

    @Test fun favoriteDue() {
        val now = LocalDateTime.of(2026, 12, 30, 10, 0)
        assertTrue(isDue("", null, now))
        assertTrue(isDue("2026-12-30", null, now))
        assertTrue(isDue("2026-12-29", null, now)) // Nachtflug, bis zum nächsten Mittag
        assertFalse(isDue("2026-12-28", null, now))
        assertFalse(isDue("2026-12-31", null, now))
        assertFalse(isDue("2026-12-30", true, now))
    }

    @Test fun serverAddress() {
        assertEquals("https://radar.example", serverUrl(" radar.example/admin "))
        assertEquals("https://radar.example:8443", serverUrl("https://radar.example:8443/"))
        assertNull(serverUrl("http://radar.example"))
        assertNull(serverUrl(""))
    }
}

package de.codekorb.flugradar.car

import android.content.Intent
import android.content.pm.ApplicationInfo
import android.content.res.Configuration
import android.net.http.HttpResponseCache
import androidx.car.app.CarAppService
import androidx.car.app.Screen
import androidx.car.app.ScreenManager
import androidx.car.app.Session
import androidx.car.app.validation.HostValidator
import java.io.File

// Einstieg für Android Auto
class RadarCarService : CarAppService() {
    override fun onCreate() {
        super.onCreate()
        // Kartenkacheln auf der Platte halten: spart Datenvolumen und schont OpenStreetMap
        if (HttpResponseCache.getInstalled() == null) runCatching { HttpResponseCache.install(File(cacheDir, "http"), 100L * 1024 * 1024) }
    }

    // Nur Android Auto und die anderen bekannten Hosts von Google dürfen sich verbinden, im Debug-Build jeder Host
    override fun createHostValidator(): HostValidator =
        if (applicationInfo.flags and ApplicationInfo.FLAG_DEBUGGABLE != 0) HostValidator.ALLOW_ALL_HOSTS_VALIDATOR
        else HostValidator.Builder(applicationContext).addAllowedHosts(androidx.car.app.R.array.hosts_allowlist_sample).build()

    override fun onCreateSession(): Session = RadarSession()
}

class RadarSession : Session() {
    lateinit var radar: Radar; private set

    override fun onCreateScreen(intent: Intent): Screen {
        radar = Radar(carContext, this)
        val screens = carContext.getCarService(ScreenManager::class.java)
        radar.onSelect = { if (screens.top is DetailScreen) screens.top.invalidate() else screens.push(DetailScreen(carContext, radar)) }
        radar.onUpdate = { (screens.top as? DetailScreen)?.invalidate() }
        return MapScreen(carContext, radar)
    }

    override fun onCarConfigurationChanged(newConfiguration: Configuration) = radar.setDark(carContext.isDarkMode)
}

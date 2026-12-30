package de.codekorb.flugradar.car

import androidx.annotation.DrawableRes
import androidx.car.app.CarContext
import androidx.car.app.CarToast
import androidx.car.app.Screen
import androidx.car.app.constraints.ConstraintManager
import androidx.car.app.model.Action
import androidx.car.app.model.ActionStrip
import androidx.car.app.model.CarIcon
import androidx.car.app.model.Header
import androidx.car.app.model.ItemList
import androidx.car.app.model.ListTemplate
import androidx.car.app.model.MessageTemplate
import androidx.car.app.model.Pane
import androidx.car.app.model.PaneTemplate
import androidx.car.app.model.Row
import androidx.car.app.model.Template
import androidx.car.app.navigation.model.MapController
import androidx.car.app.navigation.model.MapWithContentTemplate
import androidx.car.app.navigation.model.NavigationTemplate
import androidx.core.graphics.drawable.IconCompat
import androidx.lifecycle.DefaultLifecycleObserver
import androidx.lifecycle.LifecycleOwner
import androidx.lifecycle.lifecycleScope
import de.codekorb.flugradar.Favorite
import de.codekorb.flugradar.R
import de.codekorb.flugradar.flightText
import kotlinx.coroutines.launch
import java.io.IOException

private fun Screen.toast(text: String) = CarToast.makeText(carContext, text, CarToast.LENGTH_LONG).show()

private fun Screen.mapActions(radar: Radar): ActionStrip {
    fun button(@DrawableRes icon: Int, onClick: () -> Unit) =
        Action.Builder().setIcon(CarIcon.Builder(IconCompat.createWithResource(carContext, icon)).build()).setOnClickListener(onClick).build()
    return ActionStrip.Builder()
        .addAction(Action.PAN) // ohne diesen Knopf meldet Android Auto keine Berührungen der Karte
        .addAction(button(R.drawable.ic_my_location) { if (!radar.recenter()) toast("Kein Standort. Bitte in Flugradar auf dem Handy erlauben.") })
        .addAction(button(R.drawable.ic_add) { radar.zoom(1.0) })
        .addAction(button(R.drawable.ic_remove) { radar.zoom(-1.0) })
        .build()
}

// Startseite: Karte über den ganzen Bildschirm
class MapScreen(ctx: CarContext, private val radar: Radar) : Screen(ctx) {
    init {
        // nach dem Einrichten auf dem Handy vom Hinweis zur Karte wechseln
        lifecycle.addObserver(object : DefaultLifecycleObserver { override fun onStart(owner: LifecycleOwner) = invalidate() })
    }

    override fun onGetTemplate(): Template {
        if (radar.store.url.isEmpty()) return MessageTemplate.Builder("Bitte zuerst Flugradar auf dem Handy öffnen und den Server eintragen.")
            .setHeader(Header.Builder().setTitle("Flugradar").setStartHeaderAction(Action.APP_ICON).build())
            .addAction(Action.Builder().setTitle("Erneut prüfen").setOnClickListener { invalidate() }.build())
            .build()
        return NavigationTemplate.Builder()
            .setActionStrip(ActionStrip.Builder()
                .addAction(Action.Builder().setTitle("Favoriten").setOnClickListener { screenManager.push(FavoritesScreen(carContext, radar)) }.build())
                .build())
            .setMapActionStrip(mapActions(radar))
            .build()
    }
}

// Das angetippte Flugzeug neben der Karte. Titel und Zeilentitel bleiben immer gleich: Nur dann zählt Android Auto
// neue Werte oder ein anderes Flugzeug nicht als weiteren Schritt (nach fünf Schritten beendet es die App).
class DetailScreen(ctx: CarContext, private val radar: Radar) : Screen(ctx) {
    init {
        lifecycle.addObserver(object : DefaultLifecycleObserver { override fun onDestroy(owner: LifecycleOwner) = radar.select(null) })
    }

    override fun onGetTemplate(): Template {
        val a = radar.selected
        val d = radar.details
        val fav = a?.let(radar::favoriteOf)
        fun row(title: String, vararg lines: String?) = Row.Builder().setTitle(title)
            .apply { lines.filterNotNull().filter { it.isNotBlank() }.ifEmpty { listOf("unbekannt") }.take(2).forEach { addText(it) } }.build()

        val pane = Pane.Builder()
        if (a != null) {
            pane.addRow(row("Flug", listOfNotNull(a.label, d?.airline).joinToString(" · "), fav?.let { "★ " + it.note.ifEmpty { "Favorit" } }))
            pane.addRow(row("Flugobjekt", d?.type ?: a.desc ?: a.icaoType ?: a.kindName,
                listOfNotNull(a.kindName, "Militär".takeIf { a.military }, a.reg ?: d?.reg).joinToString(" · ")))
            pane.addRow(row("Strecke", d?.route))
            pane.addRow(row("Höhe und Tempo", flightText(a)))
            if (fav == null && radar.favorites != null) pane.addAction(Action.Builder().setTitle("Merken").setOnClickListener {
                lifecycleScope.launch {
                    toast(try { radar.addFavorite(a); "${a.label} gemerkt" } catch (e: IOException) { e.message ?: "Nicht gespeichert" })
                    invalidate()
                }
            }.build())
        } else pane.setLoading(true)

        return MapWithContentTemplate.Builder()
            .setContentTemplate(PaneTemplate.Builder(pane.build())
                .setHeader(Header.Builder().setTitle("Details").setStartHeaderAction(Action.BACK).build()).build())
            .setMapController(MapController.Builder().setMapActionStrip(mapActions(radar)).build())
            .build()
    }
}

// Aktuelle Favoriten, fliegende zuerst. Ein Tipp zeigt das Flugzeug auf der Karte.
class FavoritesScreen(ctx: CarContext, private val radar: Radar) : Screen(ctx) {
    override fun onGetTemplate(): Template {
        val limit = carContext.getCarService(ConstraintManager::class.java).getContentLimit(ConstraintManager.CONTENT_LIMIT_TYPE_LIST)
        val list = ItemList.Builder().setNoItemsMessage(
            if (radar.favorites == null) "Die Merkliste ist noch nicht geladen." else "Keine aktuellen Favoriten auf der Merkliste.")
        radar.favorites.orEmpty().filter { it.due }.sortedBy { it.ac == null }.take(limit).forEach { list.addItem(row(it)) }
        return ListTemplate.Builder()
            .setHeader(Header.Builder().setTitle("Favoriten").setStartHeaderAction(Action.BACK).build())
            .setSingleList(list.build())
            .build()
    }

    private fun row(f: Favorite): Row {
        val r = Row.Builder().setTitle(listOf(f.q, f.note).filter { it.isNotEmpty() }.joinToString(" · "))
        val a = f.ac ?: return r.addText("nicht in der Luft").build()
        return r.addText(flightText(a)).setOnClickListener { screenManager.popToRoot(); radar.show(a) }.build()
    }
}

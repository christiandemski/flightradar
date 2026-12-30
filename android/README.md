# Flugradar für Android Auto

Kleine Android-App, die die Live-Karte des Flugradar-Servers im Auto zeigt. Nur für den eigenen Gebrauch: Sie kommt über einen internen Test in Google Play aufs Handy und wird nicht veröffentlicht. Aufbau und Build stammen von Tankradar (`../../tankradar`).

- **Karte** mit allen Flugzeugen, verschieben und zoomen mit den Fingern. Sie folgt dem eigenen Standort, bis du sie verschiebst; der Standort-Knopf schaltet das wieder ein. Nachts dunkel, tags hell (wie Android Auto).
- **Favoriten** der Merkliste auf dem Server haben einen Ring und sind immer beschriftet. „Favoriten“ zeigt, wer gerade fliegt, ein Tipp springt hin.
- **Tipp auf ein Flugzeug:** Flug, Flugobjekt (Typ, Klasse, Kennzeichen), Strecke, Höhe und Tempo. „Merken“ setzt es auf die Merkliste, entfernen geht nur im Browser.
- Flugzeuge am Boden sind ausgeblendet, außer Favoriten.

Auf dem Handy gibt es nur die Einrichtung (Server, Passwort, Standort), die Karte läuft dort im Browser. Der Server muss per HTTPS erreichbar sein. Das Passwort liegt im privaten Speicher der App und ist von der Google-Sicherung ausgenommen.

## Warum Navigations-App
Tankradar ist als „POI“ angemeldet und teilt sich den Bildschirm. Den ganzen Bildschirm bekommen nach bisherigen Berichten nur Navigations-Apps (Google Maps, Waze, OsmAnd …), eine offizielle Regel dazu ist nicht zu finden. Deshalb steht im Manifest die Kategorie `NAVIGATION`. Die App führt aber keine Route und meldet auch keine an.

Zurück zu POI: im Manifest `category.POI` und `MAP_TEMPLATES` statt `category.NAVIGATION` und `NAVIGATION_TEMPLATES`, dazu in `MapScreen` statt `NavigationTemplate` ein `MapWithContentTemplate`.

## Bauen
```
bash build-app.sh
```
Braucht nur Docker. Führt die Tests aus und erzeugt `build/flugradar.aab` (für Google Play) und `build/flugradar.apk` (zum direkten Installieren, aber ohne Android Auto). Beim ersten Lauf entsteht der Signaturschlüssel `deploy/flugradar.keystore`, das Passwort daneben in `deploy/flugradar.keystore.txt`. Beides steht nicht in Git und gehört gesichert.

Vor jedem Update `versionCode` in `app/build.gradle.kts` um eins erhöhen.

## Google Play
Eigene App „Flugradar“ in der Play Console anlegen, dann wie in der README von Tankradar unter „Google Play einrichten“: Tester eintragen, `build/flugradar.aab` in den internen Test laden, über den Teilnahme-Link installieren. Der Paketname `de.codekorb.flugradar` steht ab dem ersten Upload fest.

Danach Flugradar auf dem Handy öffnen, Adresse und Passwort eintragen, „Speichern und testen“, Standort erlauben.

## Technik
```
app/src/main/java/de/codekorb/flugradar/
  Server.kt        Abfragen an den Flugradar-Server, Anmeldung
  Aircraft.kt      Flugzeug, Details, Texte
  Favorites.kt     Merkliste
  Viewport.kt      Kartenausschnitt und Umrechnung
  Store.kt         Adresse und Passwort
  MainActivity.kt  Einrichtung auf dem Handy
  car/Radar.kt     Zustand der Karte: laden, Standort, Gesten, Zeichenfläche
  car/MapPainter.kt, Tiles.kt   zeichnen, Kacheln von OpenStreetMap
  car/Screens.kt   Karte, Details, Favoriten
```

## Stand
**30.12.2026:** Version 1 mit der Desktop Head Unit und Android Auto 18.2 geprüft: Vollbild, Antippen, Details, Zoom, Nachtmodus und Favoritenliste funktionieren. Gefunden: Beim ersten Tipp im Vollbild rutschte die Karte weg, weil Android Auto die Knöpfe einblendet. In Version 2 behoben und geprüft. Zweiter Fund: Bei ausgeschaltetem Handy-Display fror die Karte ein, weil Samsung den Choreographer für Hintergrund-Apps anhält. Version 3 zeichnet ohne ihn; mit dunklem Display lief die Karte in der Head Unit weiter.

Offen: im Auto testen (Verschieben, Zoomen mit zwei Fingern, Ansagen von Google Maps, während Flugradar offen ist).

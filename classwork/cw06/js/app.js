// ---------- Endpoints ----------
// Part H: put the tunnel's public name in place of http://localhost:8080 in these three lines
const WMS = "http://localhost:8080/geoserver/asu_webgis/wms";
const WFS = "http://localhost:8080/geoserver/asu_webgis/wfs";
const WCS = "http://localhost:8080/geoserver/asu_webgis/wcs";
const COV = "asu_webgis__phoenix_metro_dem_3dep_30m"; // the colon becomes a double underscore
let stack = "asu_webgis:shade_finder";

// Fetch a URL and parse the reply as XML
async function getXml(url) {
    const text = await (await fetch(url)).text();
    return new DOMParser().parseFromString(text, "text/xml");
}

// ---------- Part E: WMS ----------
const map = L.map("map").setView([33.4242, -111.9281], 13);

// GetMap: one request per tile
const wms = L.tileLayer.wms(WMS, {
    layers: stack,
    styles: "",
    format: "image/png",
    transparent: true,
    version: "1.1.1"
}).addTo(map);

// GetCapabilities: list the layer names
async function getLayers() {
    const doc = await getXml(WMS + "?service=WMS&version=1.1.1&request=GetCapabilities");
    const names = [...doc.querySelectorAll("Layer > Name")].map((n) => n.textContent);
    console.log("Available layers:", names);
}

// GetFeatureInfo: popup with the top of the stack first
map.on("click", async (e) => {
    const b = map.getBounds();
    const s = map.getSize();
    const p = e.containerPoint;
    const url = WMS + "?service=WMS&version=1.1.1&request=GetFeatureInfo" +
        "&layers=" + stack + "&query_layers=" + stack + "&styles=" +
        "&srs=EPSG:4326&bbox=" + b.toBBoxString() +
        "&width=" + s.x + "&height=" + s.y +
        "&x=" + Math.round(p.x) + "&y=" + Math.round(p.y) +
        "&info_format=application/json&feature_count=5&buffer=10";
    const data = await (await fetch(url)).json();
    if (!data.features.length) return;
    // GeoServer answers bottom layer first, so reverse for top-of-stack first
    const html = data.features.slice().reverse().map((f) => {
        const layer = f.id ? f.id.split(".")[0] : "DEM pixel";
        const rows = Object.entries(f.properties)
            .map(([k, v]) => "<tr><td><b>" + k + "</b></td><td>" + (v ?? "") + "</td></tr>")
            .join("");
        return "<b>" + layer + "</b><table>" + rows + "</table>";
    }).join("<hr>");
    L.popup({ maxHeight: 300 }).setLatLng(e.latlng).setContent(html).openOn(map);
});

// DescribeLayer: which service serves each layer
async function describeLayer() {
    const doc = await getXml(WMS + "?service=WMS&version=1.1.1&request=DescribeLayer&layers=" + stack);
    for (const d of doc.querySelectorAll("LayerDescription")) {
        const q = d.querySelector("Query");
        console.log(d.getAttribute("name"), "->", d.getAttribute("owsType"),
            q ? q.getAttribute("typeName") : "", d.getAttribute("owsURL"));
    }
}

// GetLegendGraphic control
const legend = L.control({ position: "bottomright" });
legend.onAdd = function () {
    const div = L.DomUtil.create("div");
    div.style.background = "white";
    div.style.padding = "6px";
    div.style.borderRadius = "4px";
    div.innerHTML = `<img src="${WMS}?service=WMS&version=1.1.1&request=GetLegendGraphic&format=image/png&layer=asu_webgis:shade_finder" alt="Legend">`;
    return div;
};
legend.addTo(map);

// ---------- Part F: WFS ----------
// GetCapabilities: feature types with their DefaultCRS, and the operations
async function wfsCapabilities() {
    const doc = await getXml(WFS + "?service=WFS&version=2.0.0&request=GetCapabilities");
    for (const t of doc.getElementsByTagNameNS("*", "FeatureType")) {
        console.log(t.getElementsByTagNameNS("*", "Name")[0].textContent,
            t.getElementsByTagNameNS("*", "DefaultCRS")[0].textContent);
    }
    const ops = [...doc.getElementsByTagNameNS("*", "Operation")].map((o) => o.getAttribute("name"));
    console.log("operations:", ops.join(", "));
}

// DescribeFeatureType: every column, its type, required or optional
async function describeCoolingCenters() {
    const doc = await getXml(WFS + "?service=WFS&version=2.0.0&request=DescribeFeatureType&typeNames=asu_webgis:cooling_centers");
    for (const el of doc.getElementsByTagNameNS("*", "element")) {
        if (el.parentNode.localName === "schema") continue; // the feature type itself, not a column
        console.log(el.getAttribute("name"), el.getAttribute("type"),
            el.getAttribute("nillable") === "false" ? "required" : "optional");
    }
}

// GetFeature URL for any output format
function featureUrl(format) {
    return WFS + "?service=WFS&version=2.0.0&request=GetFeature" +
        "&typeNames=asu_webgis:cooling_centers" +
        "&outputFormat=" + encodeURIComponent(format) +
        "&srsName=EPSG:4326" +
        "&cql_filter=" + encodeURIComponent("kind = 'Cooling Center'");
}

// GetFeature: draw the cooling centers as circle markers
let centers;
async function getFeatures() {
    const data = await (await fetch(featureUrl("application/json"))).json();
    console.log(data.numberMatched, "rows", data.features[0]);
    if (centers) centers.remove();
    centers = L.geoJSON(data, {
        pointToLayer: (f, latlng) => L.circleMarker(latlng, {
            radius: 7, color: "#8c1d40", weight: 1.5, fillColor: "#ffc000", fillOpacity: 0.9,
            bubblingMouseEvents: false // keep the GetFeatureInfo popup from replacing this one
        }),
        onEachFeature: (f, layer) => layer.bindPopup(
            f.properties.name + "<br>" + (f.properties.city ?? ""))
    }).addTo(map);
    // Turn the WMS down to cities and rail_lines so the circles show
    stack = "asu_webgis:cities,asu_webgis:rail_lines";
    wms.setParams({ layers: stack });
    wms.setOpacity(0.5);
}

// WFS-T: POST an XML transaction, with Basic auth when a user is given
async function transaction(xml, user, pass) {
    const headers = { "Content-Type": "text/xml" };
    if (user) headers["Authorization"] = "Basic " + btoa(user + ":" + pass);
    const r = await fetch(WFS, { method: "POST", headers, body: xml });
    console.log(await r.text());
}

const head = `<wfs:Transaction service="WFS" version="1.1.0"
 xmlns:wfs="http://www.opengis.net/wfs"
 xmlns:gml="http://www.opengis.net/gml"
 xmlns:ogc="http://www.opengis.net/ogc"
 xmlns:asu_webgis="http://sgsup.asu.edu/webgis">`;
const tail = `</wfs:Transaction>`;

// Insert one cooling_centers feature (longitude first)
const insert = head + `
<wfs:Insert>
  <asu_webgis:cooling_centers>
    <asu_webgis:name>Class Demo Site</asu_webgis:name>
    <asu_webgis:kind>Cooling Center</asu_webgis:kind>
    <asu_webgis:city>Tempe</asu_webgis:city>
    <asu_webgis:geom><gml:Point srsName="EPSG:4326"><gml:pos>-111.94 33.4255</gml:pos></gml:Point></asu_webgis:geom>
  </asu_webgis:cooling_centers>
</wfs:Insert>` + tail;

// Update: gives the row already inserted kind = 'Cooling Center' so GetFeature finds it
const update = head + `
<wfs:Update typeName="asu_webgis:cooling_centers">
  <wfs:Property><wfs:Name>kind</wfs:Name><wfs:Value>Cooling Center</wfs:Value></wfs:Property>
  <wfs:Property><wfs:Name>city</wfs:Name><wfs:Value>Tempe</wfs:Value></wfs:Property>
  <ogc:Filter>
    <ogc:PropertyIsEqualTo>
      <ogc:PropertyName>name</ogc:PropertyName>
      <ogc:Literal>Class Demo Site</ogc:Literal>
    </ogc:PropertyIsEqualTo>
  </ogc:Filter>
</wfs:Update>` + tail;

// Run from the Console. The password comes from a prompt, never from this file.
async function addDemoRow() {
    const pass = prompt("GeoServer password");
    if (!pass) return;
    await transaction(insert, "admin", pass);
    await getFeatures();
}

async function fixDemoRow() {
    const pass = prompt("GeoServer password");
    if (!pass) return;
    await transaction(update, "admin", pass);
    await getFeatures();
}

// Download button: filtered rows as a zipped shapefile
document.getElementById("dl").addEventListener("click", async () => {
    const url = featureUrl("SHAPE-ZIP") + "&format_options=" + encodeURIComponent("filename:cooling_centers.zip");
    const blob = await (await fetch(url)).blob();
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = "cooling_centers.zip";
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
});

// ---------- Part G: WCS ----------
// GetCapabilities and DescribeCoverage
async function wcsInfo() {
    const cap = await getXml(WCS + "?service=WCS&version=2.0.1&request=GetCapabilities");
    const ids = [...cap.getElementsByTagNameNS("*", "CoverageId")].map((e) => e.textContent);
    const formats = [...cap.getElementsByTagNameNS("*", "formatSupported")].map((e) => e.textContent);
    console.log("coverages:", ids);
    console.log("formats:", formats);

    const desc = await getXml(WCS + "?service=WCS&version=2.0.1&request=DescribeCoverage&coverageId=" + COV);
    const env = desc.getElementsByTagNameNS("*", "Envelope")[0];
    const first = (parent, tag) => parent.getElementsByTagNameNS("*", tag)[0];
    const nil = first(desc, "nilValue");
    console.log("crs:", env.getAttribute("srsName"), "axes:", env.getAttribute("axisLabels"));
    console.log("lower:", first(env, "lowerCorner").textContent);
    console.log("upper:", first(env, "upperCorner").textContent);
    console.log("grid high:", first(desc, "high").textContent);
    console.log("band:", first(desc, "field").getAttribute("name"), "no-data:", nil ? nil.textContent : "none");
}

// GetCoverage button: DEM clipped to the current view
document.getElementById("dem").addEventListener("click", () => {
    const b = map.getBounds();
    const sw = L.CRS.EPSG3857.project(b.getSouthWest());
    const ne = L.CRS.EPSG3857.project(b.getNorthEast());
    const url = WCS + "?service=WCS&version=2.0.1&request=GetCoverage&coverageId=" + COV +
        "&subset=X(" + sw.x.toFixed(0) + "," + ne.x.toFixed(0) + ")" +
        "&subset=Y(" + sw.y.toFixed(0) + "," + ne.y.toFixed(0) + ")" +
        "&scaleFactor=0.25&format=image/tiff";
    console.log(url);
    window.location.href = url;
});

// ---------- Run the Console checks in order ----------
(async () => {
    await getLayers();
    await describeLayer();       // runs while stack is still shade_finder
    await wfsCapabilities();
    await describeCoolingCenters();
    await getFeatures();         // then turns the WMS down to cities + rail_lines
    await wcsInfo();
})();
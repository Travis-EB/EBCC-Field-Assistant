# EBCC Field Assistant — LOCAL UI PREVIEW server (dev only).
#
# This is a dependency-free static file server used ONLY to preview the frontend
# on machines without Node.js / the SWA CLI. It MOCKS the /api/* and /.auth/*
# endpoints as a signed-in ADMIN so the full UI (including Manage Users) can be
# viewed. It is NOT the real backend and must never be used in production.
#
# For real end-to-end testing use the Azure Static Web Apps CLI:  swa start
#
# Usage:  powershell -ExecutionPolicy Bypass -File dev\static-server.ps1 -Port 8791
param(
  [int]$Port = 8791,
  [string]$Root = "$(Split-Path -Parent $PSScriptRoot)\public"
)
$ErrorActionPreference = 'Stop'
$mime = @{
  '.html'='text/html; charset=utf-8'; '.js'='text/javascript; charset=utf-8';
  '.css'='text/css; charset=utf-8'; '.json'='application/json; charset=utf-8';
  '.webmanifest'='application/manifest+json; charset=utf-8';
  '.png'='image/png'; '.woff2'='font/woff2'; '.svg'='image/svg+xml';
  '.ico'='image/x-icon'; '.jpg'='image/jpeg'; '.jpeg'='image/jpeg'
}
$listener = New-Object System.Net.HttpListener
$listener.Prefixes.Add("http://localhost:$Port/")
$listener.Start()
$ticketCounter = 21099
# Sign-in failure modes for testing the auth gate. Switch with GET /_authmode?m=<mode>:
#   ok (default) | signedout | reject401 | html | err500 | flaky (reject401 until the next sign-in)
$script:authMode = 'ok'
# Which states' schedules the mock user may change. Switch with GET /_sched?s=TX,CA | TX | CA | none
$script:sched = @('TX', 'CA')
# The project list, kept in memory so move dates, retention and schedule edits stick.
# {{d+N}} / {{d-N}} = a date N days from today, so the board always has a job on
# site (green), one starting soon (yellow) and one far out (red).
$projectsTpl = @'
{"projects":[
{"code":"26-292-03","name":"PROSPER RETAIL","start":"{{d-40}}","finish":"{{d+55}}","board":null,"createdAt":"2026-06-01T10:00:00Z","lastFileAt":"2026-08-04T10:00:00Z","fuelRate":4.74,"state":"TX","active":true,
 "moves":[{"start":"{{d-40}}","finish":"{{d-12}}"},{"start":"{{d-3}}","finish":"{{d+12}}"},{"start":"{{d+40}}","finish":"{{d+55}}"}],"movesSet":true,
 "foreman":{"email":"maria.lopez@earthbasics.net","name":"Maria Lopez"},
 "schedule":[{"id":"a1","kind":"machine","name":"Scraper: CAT651","qty":4,"start":"{{d-38}}","end":"{{d+2}}","note":""},
  {"id":"a2","kind":"machine","name":"Bulldozer: CAT D8T","qty":1,"start":"{{d-38}}","end":"{{d+5}}","note":""},
  {"id":"a10","kind":"machine","name":"Blade: JD772/CAT140","qty":2,"start":"{{d-1}}","end":"{{d+12}}","note":""},
  {"id":"a11","kind":"machine","name":"Mixer: Cat RM500","qty":1,"start":"{{d+3}}","end":"{{d+9}}","note":""},
  {"id":"a12","kind":"machine","name":"Blade: JD772/CAT140","qty":1,"start":"{{d+40}}","end":"{{d+55}}","note":""},
  {"id":"a3","kind":"person","name":"Maria Lopez","start":"{{d-38}}","end":"{{d+12}}","note":"Foreman","linkId":"a1"},
  {"id":"a4","kind":"person","name":"Ben Carter","start":"{{d-1}}","end":"{{d+12}}","note":"","linkId":"a10"},
  {"id":"a7","kind":"material","name":"Lime","qty":1,"amount":"400 tons","start":"{{d+4}}","end":"{{d+6}}","note":""},
  {"id":"a8","kind":"machine","name":"Water Truck","qty":2,"start":"{{d-10}}","end":"","note":""},
  {"id":"a9","kind":"person","name":"Gabriel Arriaga","start":"{{d-3}}","end":"{{d+12}}","note":"","linkId":"a8"}],
 "fileCount":2,"totalSize":3300000,"links":[{"name":"Procore","url":"https://app.procore.com/2024/project/home"},{"name":"Autodesk Docs","url":"https://acc.autodesk.com/docs/files/projects/abc123"}]},
{"code":"26-100-03","name":"NL35 III PH 1 - SITE & BUILDING 7","start":"{{d-60}}","finish":"{{d+30}}","createdAt":"2026-05-01T10:00:00Z","lastFileAt":"2026-09-20T10:00:00Z","state":"CA","active":true,
 "moves":[{"start":"{{d-60}}","finish":"{{d-20}}"},{"start":"{{d+9}}","finish":"{{d+30}}"},{"start":"","finish":""}],"movesSet":true,
 "schedule":[{"id":"n1","kind":"machine","name":"Blade: JD 772D/Cat 140","qty":1,"start":"{{d+9}}","end":"{{d+30}}","note":""},{"id":"n2","kind":"machine","name":"Scraper: CAT657","qty":6,"start":"{{d-60}}","end":"{{d-20}}","note":""}],
 "fileCount":5,"totalSize":12000000},
{"code":"26-086-03","name":"ACN 6 - SHELL","start":"{{d-90}}","finish":"{{d+50}}","createdAt":"2026-04-01T10:00:00Z","state":"TX","active":true,
 "moves":[{"start":"{{d-90}}","finish":"{{d-50}}"},{"start":"{{d+30}}","finish":"{{d+50}}"},{"start":"","finish":""}],"movesSet":true,"schedule":[],"fileCount":3,"totalSize":2100000},
{"code":"26-013-03","name":"CORE 5 PLEASANT RUN","start":"{{d-20}}","finish":"{{d+20}}","createdAt":"2026-03-01T10:00:00Z","state":"TX","active":true,
 "moves":[{"start":"{{d-20}}","finish":"{{d+20}}"},{"start":"","finish":""},{"start":"","finish":""}],"movesSet":false,
 "schedule":[{"id":"c1","kind":"machine","name":"772","qty":1,"start":"{{d-5}}","end":"{{d+6}}","note":""},{"id":"c2","kind":"machine","name":"Compactor: CAT824","qty":1,"start":"{{d-5}}","end":"{{d+6}}","note":""}],"fileCount":1,"totalSize":400000},
{"code":"25-316-03","name":"DFW NORTHWEST DISTRIBUTION aka CORINTH SPEC","createdAt":"2025-11-01T10:00:00Z","state":"TX","active":true,"retentionBilled":{"at":"2026-11-30T16:00:00Z","by":"travis@earthbasics.net"},
 "moves":[{"start":"2026-02-02","finish":"2026-04-10"},{"start":"2026-06-01","finish":"2026-06-20"},{"start":"","finish":""}],"movesSet":true,"schedule":[],"fileCount":22,"totalSize":51000000},
{"code":"25-079-02","name":"FOX FIELD WEST BUILDING 1","createdAt":"2026-09-28T10:00:00Z","moves":[{"start":"","finish":""},{"start":"","finish":""},{"start":"","finish":""}],"movesSet":false,"fileCount":0,"totalSize":0},
{"code":"24-279-02","name":"AMAZON HESPERIA CAZ5","createdAt":"2025-02-01T10:00:00Z","state":"CA","active":true,"archived":true,"archivedAt":"2026-11-02T10:00:00Z","archivedBy":"travis@earthbasics.net","fileCount":41,"totalSize":88000000},
{"code":"24-926-00","name":"WEST CREEK","createdAt":"2025-01-10T10:00:00Z","archived":true,"archivedAt":"2026-08-15T10:00:00Z","archivedBy":"travis@earthbasics.net","fileCount":12,"totalSize":9000000}],
"deleted":[{"code":"25-033-02","name":"DISTRICT 6 NORTH","state":"CA","deletedAt":"2026-11-20T10:00:00Z","deletedBy":"travis@earthbasics.net","fileCount":7,"totalSize":5400000}]}
'@
$script:projects = ([regex]::Replace($projectsTpl, '\{\{d([+-]\d+)\}\}', { param($m) (Get-Date).AddDays([int]$m.Groups[1].Value).ToString('yyyy-MM-dd') })) | ConvertFrom-Json
# The operator list (see api/operators). Example people only; Gabriel on the sample schedule is deliberately not on it.
$script:ops = '[{"id":"op1","name":"Maria Lopez","rating":"A","state":"TX","title":"Foreman","phone":"214-555-0101","email":"maria.lopez@earthbasics.net","src":"manual"},{"id":"op2","name":"Ben Carter","rating":"B","state":"TX","title":"Blade operator","phone":"","email":"","src":"manual"},{"id":"op3","name":"Sam Example","rating":"C","state":"CA","title":"Scraper operator","phone":"","email":"","src":"import"},{"id":"op4","name":"Robin Sample","rating":"A","state":"CA","title":"Blade operator","phone":"","email":"","src":"import"},{"id":"op6","name":"Casey Mockup","rating":"A","state":"CA","title":"Grade Checker","phone":"","email":"","src":"clue"},{"id":"op7","name":"Drew Mockup","rating":"","state":"TX","title":"Grade Checker","phone":"","email":"","src":"clue"},{"id":"op5","name":"Jo Placeholder","rating":"","state":"","title":"Laborer","phone":"","email":"","src":"import"}]' | ConvertFrom-Json
$script:opsImportedAt = ''
# CEO Dashboard: /_dash?on=0|1 makes the preview account an admin (no dashboard) or an executive. The view is worked out by the real rules
# (dev/dashboard/mock-view.js) from made-up figures, or from .claude/dashboard-facts.local.json when that file is there.
$script:dash = $true
$script:dashNode = Join-Path $env:LOCALAPPDATA 'Programs\node\node.exe'
$script:dashGoals = ''   # the revenue goals last saved in the preview (the posted JSON)
# /_dash?facts=sample uses the made-up figures even when a local figures file is there (=local goes back).
# /_dash?hours=0 is the dashboard before any machine hours were read from the database (=1 goes back).
# "Update now" is answered as asked for; the new figures "arrive" 20 seconds later.
$script:dashSample = $false
$script:dashHours = $true
$script:dashAsked = $null
$script:dashLoaded = (Get-Date).ToUniversalTime().Date.AddHours(9).AddMinutes(2)
# The Schedule's machine list (see api/equipment). Made-up units. Empty until "Sync equipment from Clue" is saved.
$script:fleetAll = '[{"id":"11","name":"657-9001","make":"Caterpillar","model":"657G","year":"2006","type":"Scraper","cls":"","div":""},{"id":"12","name":"657-9002","make":"Caterpillar","model":"657G","year":"2007","type":"Scraper","cls":"","div":""},{"id":"13","name":"657-9003","make":"Caterpillar","model":"657E","year":"1988","type":"Scraper","cls":"","div":""},{"id":"14","name":"772-9004","make":"John Deere","model":"772G","year":"2019","type":"Motor Grader","cls":"","div":""},{"id":"15","name":"D8-9005","make":"CATERPILLAR","model":"D8T","year":"2019","type":"Dozer (Crawler)","cls":"","div":""},{"id":"16","name":"824H-9006","make":"Caterpillar","model":"824H","year":"2014","type":"Dozer (Wheeled)","cls":"","div":""},{"id":"17","name":"240-9007","make":"WIRTGEN","model":"WR 240I","year":"2021","type":"Recycler / Stabilizer","cls":"","div":""},{"id":"18","name":"VOLVO A40G #900008","make":"Volvo","model":"A40G","year":"","type":"Dump Truck (Articulated)","cls":"","div":"Texas"},{"id":"19","name":"84\" Smooth Roller Sample Ranch","make":"","model":"","year":"","type":"Roller / Vibratory Soil Compactor","cls":"","div":"California"},{"id":"20","name":"PT-09","make":"CATERPILLAR","model":"Other","year":"2017","type":"Other Heavy Equipment","cls":"","div":""}]' | ConvertFrom-Json
$script:fleet = @(); $script:fleetAt = ''
function Fleet-Json { return '"equipment":' + (ConvertTo-Json -InputObject @($script:fleet) -Depth 4 -Compress) + ',"syncedAt":"' + $script:fleetAt + '","syncedBy":"' + $(if ($script:fleetAt) { 'Travis Pecoy' } else { '' }) + '"' }
function Ops-Json { return '"operators":' + (ConvertTo-Json -InputObject @($script:ops | Sort-Object name) -Depth 4 -Compress) + ',"updatedAt":"","importedAt":"' + $script:opsImportedAt + '","importedBy":"' + $(if ($script:opsImportedAt) { 'Travis Pecoy' } else { '' }) + '"' }
# Mock per-job board (Active Jobs hub). Mutated in memory by POST /api/project-board.
$d0 = (Get-Date).ToString('yyyy-MM-dd'); $dm3 = (Get-Date).AddDays(-3).ToString('yyyy-MM-dd'); $dp4 = (Get-Date).AddDays(4).ToString('yyyy-MM-dd'); $dm1 = (Get-Date).AddDays(-1).ToString('yyyy-MM-dd')
$boardJson = '{"id":"board:26-292-03","type":"project_board","code":"26-292-03","tasks":[' +
  '{"id":"t1","text":"Plans sent to the model guys","phase":"1st move","assignee":null,"due":"","done":true,"doneBy":{"email":"travis@earthbasics.net","name":"Travis Pecoy"},"doneAt":"2026-10-02T15:00:00Z","createdBy":{"email":"travis@earthbasics.net","name":"Travis Pecoy"},"createdAt":"2026-10-01T15:00:00Z","updatedAt":"2026-10-02T15:00:00Z"},' +
  '{"id":"t2","text":"Job book created","phase":"1st move","assignee":null,"due":"","done":true,"doneBy":{"email":"travis@earthbasics.net","name":"Travis Pecoy"},"doneAt":"2026-10-02T15:00:00Z","createdBy":{"email":"travis@earthbasics.net","name":"Travis Pecoy"},"createdAt":"2026-10-01T15:00:00Z","updatedAt":"2026-10-02T15:00:00Z"},' +
  '{"id":"t3","text":"Walk the site with the superintendent","phase":"1st move","assignee":{"email":"maria.lopez@earthbasics.net","name":"Maria Lopez"},"due":"' + $dm3 + '","done":false,"doneBy":null,"doneAt":"","createdBy":{"email":"travis@earthbasics.net","name":"Travis Pecoy"},"createdAt":"2026-10-01T15:00:00Z","updatedAt":"2026-10-01T15:00:00Z"},' +
  '{"id":"t4","text":"Lime scheduled (note the date)","phase":"1st move","assignee":{"email":"ben.carter@earthbasics.net","name":"Ben Carter"},"due":"' + $dp4 + '","done":false,"doneBy":null,"doneAt":"","createdBy":{"email":"travis@earthbasics.net","name":"Travis Pecoy"},"createdAt":"2026-10-01T15:00:00Z","updatedAt":"2026-10-01T15:00:00Z"},' +
  '{"id":"t5","text":"Count all loads, but only signed tickets for Durango","phase":"General","assignee":null,"due":"","done":false,"doneBy":null,"doneAt":"","createdBy":{"email":"ncowles@earthbasics.net","name":"Nick Cowles"},"createdAt":"2026-10-05T15:00:00Z","updatedAt":"2026-10-05T15:00:00Z"},' +
  '{"id":"t6","text":"Walk with the concrete guy before demob","phase":"2nd move","assignee":null,"due":"","done":true,"doneBy":{"email":"maria.lopez@earthbasics.net","name":"Maria Lopez"},"doneAt":"2026-10-12T15:00:00Z","createdBy":{"email":"travis@earthbasics.net","name":"Travis Pecoy"},"createdAt":"2026-10-01T15:00:00Z","updatedAt":"2026-10-12T15:00:00Z"}' +
  '],"notes":"- Trucking is Durango on this one - count all loads but only signed tickets get paid\n- Super is Mike (GC) - on site after 7am\n- Haul road off the north entrance only","notesBy":"Nick Cowles","notesAt":"' + $dm1 + 'T14:00:00Z","minutes":[' +
  '{"id":"m1","kind":"minutes","date":"' + $dm3 + '","title":"GC weekly meeting","body":"EB responsibilities:\n- Finish pad grading by Friday\n- Lime on the north lot next week (Brian to confirm date)\n- Super wants the haul road watered twice a day","createdBy":{"email":"brian@earthbasics.net","name":"Brian Colin"},"createdAt":"' + $dm3 + 'T20:00:00Z","updatedAt":"' + $dm3 + 'T20:00:00Z"},' +
  '{"id":"m2","kind":"lookahead","date":"' + $dm1 + '","title":"3-week look-ahead","body":"Wk 1: pad + lime\nWk 2: base rock, curbs start\nWk 3: sidewalks, topsoil","createdBy":{"email":"jasonb@earthbasics.net","name":"Jason Bowers"},"createdAt":"' + $dm1 + 'T20:00:00Z","updatedAt":"' + $dm1 + 'T20:00:00Z"},' +
  '{"id":"m3","kind":"minutes","date":"2026-10-01","title":"Kickoff","body":"Scope confirmed. Count all loads; only signed Durango tickets get paid.","createdBy":{"email":"ncowles@earthbasics.net","name":"Nick Cowles"},"createdAt":"2026-10-01T20:00:00Z","updatedAt":"2026-10-01T20:00:00Z"}' +
  '],"contacts":[' +
  '{"id":"c1","role":"GC Superintendent","name":"Mike Dawson","company":"Harmonson Builders","phone":"(214) 555-0142","email":"mike@harmonson.com","note":"On site after 7am"},' +
  '{"id":"c2","role":"Trucking","name":"Dispatch","company":"Durango Trucking","phone":"972-555-0188","email":"dispatch@durangotrucking.com","note":"Signed tickets only"},' +
  '{"id":"c3","role":"Lime","name":"Carla Reyes","company":"Texas Lime Co","phone":"+1 817 555 0199","email":"","note":""},' +
  '{"id":"c4","role":"Saw cut","name":"","company":"Precision Cutting","phone":"469.555.0120","email":"","note":""}' +
  '],"summary":{"open":3,"done":3,"updatedAt":"' + $dm1 + 'T14:00:00Z"},"updatedAt":"' + $dm1 + 'T14:00:00Z"}'
$script:board = $boardJson | ConvertFrom-Json
# Scope items: what needs to be done, in the 'Scope' section of the action items
$script:board.tasks = @($script:board.tasks) + @(
  [pscustomobject]@{ id = 'sn1'; text = 'Lime the west side - crane path included. Finish it before the steel goes up.'; phase = 'Scope'; assignee = $null; due = ''; done = $false; doneBy = $null; doneAt = ''; date = $dm1; createdBy = [pscustomobject]@{ email = 'brian@earthbasics.net'; name = 'Brian Colin' }; createdAt = ($dm1 + 'T15:00:00Z'); updatedAt = ($dm1 + 'T15:00:00Z') },
  [pscustomobject]@{ id = 'sn2'; text = 'Mass grading - 45,000 CY (was on the schedule ' + $dm3 + ' onward)'; phase = 'Scope'; assignee = $null; due = ''; done = $false; doneBy = $null; doneAt = ''; date = $dm3; createdBy = [pscustomobject]@{ email = ''; name = 'Schedule' }; createdAt = ($dm3 + 'T15:00:00Z'); updatedAt = ($dm3 + 'T15:00:00Z'); src = 'schedule' }
)
# Attachments (files from the job book hung on an action item): two samples,
# the files uploaded through the picker in this session, and the helpers the board modes use.
$attMaria = [pscustomobject]@{ email = 'maria.lopez@earthbasics.net'; name = 'Maria Lopez' }
($script:board.tasks | Where-Object { $_.id -eq 'sn1' }) | Add-Member -NotePropertyName files -NotePropertyValue @([pscustomobject]@{ folder = 'Plans'; name = 'Site Takeoff.kmz'; by = [pscustomobject]@{ email = 'brian@earthbasics.net'; name = 'Brian Colin' }; at = ($dm1 + 'T15:00:00Z') })
($script:board.tasks | Where-Object { $_.id -eq 't4' }) | Add-Member -NotePropertyName files -NotePropertyValue @([pscustomobject]@{ folder = 'Geotech'; name = 'Soils Report.pdf'; by = $attMaria; at = ($dm1 + 'T16:00:00Z') })
$script:extraFiles = [ordered]@{}
$script:filesMode = 'ok'
function Extra-Files-Json { $o = ''; foreach ($k in $script:extraFiles.Keys) { $v = $script:extraFiles[$k]; $o += ',{"name":' + (ConvertTo-Json $k -Compress) + ',"folder":' + (ConvertTo-Json ([string]$v.folder) -Compress) + ',"size":' + $v.size + ',"lastModified":"' + $v.at + '","contentType":"application/octet-stream"}' }; return $o }
function Board-Item($target, $id) { return ($script:board.tasks | Where-Object { $_.id -eq $id } | Select-Object -First 1) }
function Att-List($item) { if ($item -and $item.PSObject.Properties['files']) { return @($item.files) }; return @() }
function Att-Add($item, $f, $me, $now) {
  $cur = @(Att-List $item)
  if (@($cur | Where-Object { $_.name -eq [string]$f.name -and $_.folder -eq [string]$f.folder }).Count -eq 0) { $cur += [pscustomobject]@{ folder = [string]$f.folder; name = [string]$f.name; by = $me; at = $now } }
  $item | Add-Member -NotePropertyName files -NotePropertyValue @($cur) -Force
}
# ---- job map fixtures: a small site KML near Prosper, and a geotech reading with four borings ----
$script:sampleKml = '<?xml version="1.0" encoding="UTF-8"?><kml xmlns="http://www.opengis.net/kml/2.2"><Document><name>Prosper Retail takeoff</name>' +
  '<Style id="pad"><LineStyle><color>ff00ffff</color><width>2</width></LineStyle><PolyStyle><color>8000ffff</color></PolyStyle></Style>' +
  '<Style id="lane"><LineStyle><color>ff0000ff</color><width>2</width></LineStyle><PolyStyle><color>800000ff</color></PolyStyle></Style>' +
  '<Style id="lot_n"><LineStyle><color>ffff9000</color><width>2</width></LineStyle><PolyStyle><color>66ff9000</color></PolyStyle></Style>' +
  '<StyleMap id="lot"><Pair><key>normal</key><styleUrl>#lot_n</styleUrl></Pair><Pair><key>highlight</key><styleUrl>#lane</styleUrl></Pair></StyleMap>' +
  '<Placemark><name>Limits of grading</name><Style><LineStyle><color>ffffffff</color><width>3</width></LineStyle></Style><LineString><coordinates>-96.8030,33.2350 -96.7990,33.2350 -96.7990,33.2376 -96.8030,33.2376 -96.8030,33.2350</coordinates></LineString></Placemark>' +
  '<Folder><name>Sectional Areas</name>' +
    '<Folder><name>Building Pad - 8"</name><Placemark><name>Pad A</name><description><![CDATA[<b>Area:</b> 42,300 sf<br>Select fill 8 in]]></description><styleUrl>#pad</styleUrl><Polygon><outerBoundaryIs><LinearRing><coordinates>-96.8020,33.2358 -96.8004,33.2358 -96.8004,33.2368 -96.8020,33.2368 -96.8020,33.2358</coordinates></LinearRing></outerBoundaryIs></Polygon></Placemark></Folder>' +
    '<Folder><name>Fire Lane - 6"</name><Placemark><name>Fire lane</name><styleUrl>#lane</styleUrl><Polygon><outerBoundaryIs><LinearRing><coordinates>-96.8024,33.2354 -96.7996,33.2354 -96.7996,33.2356 -96.8024,33.2356 -96.8024,33.2354</coordinates></LinearRing></outerBoundaryIs></Polygon></Placemark></Folder>' +
    '<Folder><name>Parking - 5"</name><visibility>0</visibility><Placemark><name>East lot</name><styleUrl>#lot</styleUrl><Polygon><outerBoundaryIs><LinearRing><coordinates>-96.8002,33.2358 -96.7993,33.2358 -96.7993,33.2372 -96.8002,33.2372 -96.8002,33.2358</coordinates></LinearRing></outerBoundaryIs></Polygon></Placemark></Folder>' +
  '</Folder>' +
  '<Folder><name>Control</name><Placemark><name>BM-1</name><ExtendedData><Data name="Elev"><value>712.44</value></Data></ExtendedData><Point><coordinates>-96.8027,33.2352,0</coordinates></Point></Placemark><Placemark><name>Haul road entrance</name><Point><coordinates>-96.7992,33.2374,0</coordinates></Point></Placemark></Folder>' +
  '</Document></kml>'
$jobMapJson = '{"code":"26-292-03","defaultFile":{"folder":"Plans","name":"Site Takeoff.kmz"},"updatedAt":"2026-11-20T15:00:00Z","geotech":{"status":"done","file":{"folder":"Geotech","name":"Soils Report.pdf","size":900000},"pageCount":64,"prepared":0,"parts":3,' +
  '"startedBy":{"email":"travis@earthbasics.net","name":"Travis Pecoy"},"startedAt":"2026-11-20T14:50:00Z","finishedAt":"2026-11-20T14:58:00Z","error":"","warnings":["pages 61–64: the reply could not be read"],' +
  '"report":{"title":"Geotechnical Engineering Report","firm":"Alpha Testing","reportDate":"March 12, 2026","projectName":"Prosper Retail"},"planPages":[18,19],"borings":[' +
  '{"id":"B-1","kind":"boring","page":21,"dateDrilled":"3/4/2026","surfaceElevation":"712.5","totalDepthFt":20,"lat":33.2363,"lon":-96.8012,"reportLat":33.2363,"reportLon":-96.8012,"placed":"report","northing":"","easting":"","locationNote":"","groundwater":"Seepage at 14 ft during drilling; dry at completion","notes":"Boring backfilled with cuttings.","strata":[{"topFt":0,"bottomFt":3,"description":"Dark brown CLAY (CH), stiff, moist, with roots to 1 ft","uscs":"CH"},{"topFt":3,"bottomFt":9,"description":"Tan and light gray CLAY (CH), very stiff, with calcareous nodules","uscs":"CH"},{"topFt":9,"bottomFt":20,"description":"Gray weathered LIMESTONE, hard","uscs":""}],"samples":[{"depthFt":2,"type":"Shelby","blows":"","moisturePct":"24","dryDensityPcf":"98","liquidLimit":"62","plasticityIndex":"38","passing200Pct":"91","pocketPenTsf":"3.5","other":""},{"depthFt":6,"type":"SPT","blows":"7-9-12","moisturePct":"19","dryDensityPcf":"","liquidLimit":"","plasticityIndex":"","passing200Pct":"","pocketPenTsf":"4.5+","other":""},{"depthFt":10,"type":"SPT","blows":"50/3\"","moisturePct":"","dryDensityPcf":"","liquidLimit":"","plasticityIndex":"","passing200Pct":"","pocketPenTsf":"","other":"TCP refusal"}]},' +
  '{"id":"B-2","kind":"boring","page":22,"dateDrilled":"3/4/2026","surfaceElevation":"710.8","totalDepthFt":15,"lat":33.2355,"lon":-96.8001,"reportLat":33.2355,"reportLon":-96.8001,"placed":"report","northing":"","easting":"","locationNote":"","groundwater":"Not encountered","notes":"","strata":[{"topFt":0,"bottomFt":2,"description":"FILL: brown sandy clay with gravel","uscs":""},{"topFt":2,"bottomFt":15,"description":"Tan CLAY (CL), stiff to very stiff","uscs":"CL"}],"samples":[{"depthFt":4,"type":"Shelby","blows":"","moisturePct":"17","dryDensityPcf":"108","liquidLimit":"41","plasticityIndex":"22","passing200Pct":"","pocketPenTsf":"3.0","other":""}]},' +
  '{"id":"B-3","kind":"boring","page":23,"dateDrilled":"3/5/2026","surfaceElevation":"","totalDepthFt":15,"lat":33.2371,"lon":-96.7997,"reportLat":null,"reportLon":null,"placed":"manual","placedBy":"Travis Pecoy","northing":"7135204.6","easting":"2489115.2","locationNote":"East lot, near the detention pond","groundwater":"Water at 11 ft after 24 hours","notes":"","strata":[{"topFt":0,"bottomFt":15,"description":"Dark gray CLAY (CH), firm, wet below 10 ft","uscs":"CH"}],"samples":[]},' +
  '{"id":"TP-1","kind":"test pit","page":26,"dateDrilled":"3/6/2026","surfaceElevation":"","totalDepthFt":8,"lat":null,"lon":null,"reportLat":null,"reportLon":null,"placed":"","northing":"","easting":"","locationNote":"North of the building pad","groundwater":"Dry","notes":"","strata":[{"topFt":0,"bottomFt":8,"description":"Clayey SAND (SC), medium dense","uscs":"SC"}],"samples":[]}' +
  ']}}'
$script:jobMap = $jobMapJson | ConvertFrom-Json
$script:jobMapDone = $jobMapJson | ConvertFrom-Json
$script:jobMapPolls = 0
# Where the two sample map files sit. They start in Plans (where the map used to read them); GET /_mapfolder?f=Takeoffs moves both.
$script:mapFolder = @{ 'Site Takeoff.kmz' = 'Plans'; 'Erosion Control.kml' = 'Plans' }
$script:planJpg = $null
function JobMap-Json { return '{"ok":true,"map":' + (ConvertTo-Json -InputObject $script:jobMap -Depth 12 -Compress) + '}' }
function New-BoardId { return ([guid]::NewGuid().ToString('N').Substring(0, 10)) }
# Moves, like api/shared/board.js: a section belongs to a move; in a move, only its sections (and General) count.
# The move checklists, read from the real server module like the start-up checklist below.
$script:moveTpl = @{ '1st move' = @(); '2nd move' = @(); '3rd move' = @() }
try {
  $mtSrc = [IO.File]::ReadAllText((Join-Path (Split-Path -Parent $PSScriptRoot) 'api\shared\boardTemplates.js'), [Text.Encoding]::UTF8)
  $mtBlk = [regex]::Match($mtSrc, '(?s)const BOARD_TEMPLATES = \{(.*?)\n\};').Groups[1].Value
  $mtKey = ''
  foreach ($ln in ($mtBlk -split "`n")) {
    $m1 = [regex]::Match($ln, "^\s*'([^']+)':\s*\[")
    if ($m1.Success) { $mtKey = $m1.Groups[1].Value; $script:moveTpl[$mtKey] = @(); continue }
    $m2 = [regex]::Match($ln, "^\s*'(.+)',\s*$")
    if ($m2.Success -and $mtKey) { $script:moveTpl[$mtKey] += $m2.Groups[1].Value }
  }
} catch { Write-Host "move checklists not loaded: $_" }
function Move-OfPhase($ph) {
  if (@($script:startItems | Where-Object { $_.phase -eq $ph }).Count -gt 0) { return 1 }
  if ($ph -eq '1st move') { return 1 }; if ($ph -eq '2nd move') { return 2 }; if ($ph -eq '3rd move') { return 3 }
  return 0
}
function Board-Recompute {
  $mv = 0; if ($script:board.PSObject.Properties['move']) { $mv = [int]$script:board.move }
  $view = @($script:board.tasks | Where-Object { $m = Move-OfPhase $_.phase; (-not $mv) -or (-not $m) -or ($m -eq $mv) })
  $open = @($view | Where-Object { -not $_.done }).Count
  $script:board.summary.open = $open; $script:board.summary.done = $view.Count - $open
  if ($mv) {
    $script:board.summary | Add-Member -NotePropertyName move -NotePropertyValue $mv -Force
    $script:board.summary | Add-Member -NotePropertyName parked -NotePropertyValue (@($script:board.tasks | Where-Object { -not $_.done }).Count - $open) -Force
  }
  $script:board.summary.updatedAt = (Get-Date).ToUniversalTime().ToString('o'); $script:board.updatedAt = $script:board.summary.updatedAt
}
function Board-Json { return (ConvertTo-Json -InputObject $script:board -Depth 10 -Compress) }
# Job start-up checklist: read from the real server module so the mock never drifts from it.
$script:startItems = @()
try {
  $tplSrc = [IO.File]::ReadAllText((Join-Path (Split-Path -Parent $PSScriptRoot) 'api\shared\boardTemplates.js'), [Text.Encoding]::UTF8)
  $tplBlk = [regex]::Match($tplSrc, '(?s)const START_CHECKLIST = \{(.*?)\n\};').Groups[1].Value
  $tplPh = ''
  foreach ($ln in ($tplBlk -split "`n")) {
    $m1 = [regex]::Match($ln, "^\s*'([^']+)':\s*\[")
    if ($m1.Success) { $tplPh = $m1.Groups[1].Value; continue }
    $m2 = [regex]::Match($ln, "^\s*'(.+)',\s*$")
    if ($m2.Success -and $tplPh) { $script:startItems += [pscustomobject]@{ phase = $tplPh; text = $m2.Groups[1].Value } }
  }
} catch { Write-Host "start checklist not loaded: $_" }
# Checklists per state (see api/checklists): both states start as the built-in lists; POST replaces one list.
$script:tplNames = @(@($script:startItems | ForEach-Object { $_.phase } | Select-Object -Unique) + @('1st move', '2nd move', '3rd move'))
function New-TplSet { $set = @{}; foreach ($n in $script:tplNames) { if ($script:moveTpl.ContainsKey($n)) { $set[$n] = @($script:moveTpl[$n]) } else { $set[$n] = @($script:startItems | Where-Object { $_.phase -eq $n } | ForEach-Object { $_.text }) } }; return $set }
$script:tpl = @{ TX = (New-TplSet); CA = (New-TplSet) }
$script:tplUpdated = @{}
function Tpl-Json {
  $states = @()
  foreach ($st in 'TX', 'CA') {
    $parts = @(); foreach ($n in $script:tplNames) { $parts += ((ConvertTo-Json $n -Compress) + ':' + (ConvertTo-Json -InputObject @($script:tpl[$st][$n]) -Compress)) }
    $states += ('"' + $st + '":{' + ($parts -join ',') + '}')
  }
  $can = '[' + ((@($script:sched) | ForEach-Object { '"' + $_ + '"' }) -join ',') + ']'
  return '"lists":{' + ($states -join ',') + '},"names":' + (ConvertTo-Json -InputObject @($script:tplNames) -Compress) + ',"startKey":"Job start-up","startPhases":' + (ConvertTo-Json -InputObject @($script:tplNames | Select-Object -First ($script:tplNames.Count - 3)) -Compress) + ',"updated":' + (ConvertTo-Json -InputObject $script:tplUpdated -Compress) + ',"canEdit":' + $can
}
# Site photos (see api/project-photos): the files in Site Photos, kept in memory so an upload shows up, and the
# photo log beside them. Three sample photos: one with a GPS pin on the sample site, two not placed.
$script:photoFiles = [ordered]@{}
foreach ($pn in @(($d0 + '-1760000000000-1.jpg'), ($d0 + '-1760000000000-2.jpg'), ($dm3 + '-1759000000000-1.jpg'))) { $script:photoFiles[$pn] = @{ url = '/icons/logo.png'; bytes = $null; at = ($pn.Substring(0, 10) + 'T14:00:00Z') } }
$script:photoLog = @{ items = @{}; days = @{} }
$script:photoLog.items[($d0 + '-1760000000000-1.jpg')] = @{ takenAt = ($d0 + 'T09:41:00'); takenSrc = 'exif'; lat = 33.2364; lng = -96.8010; pin = 'gps'; note = 'Pad A at grade'; by = @{ email = 'maria.lopez@earthbasics.net'; name = 'Maria Lopez' }; at = ($d0 + 'T15:00:00Z') }
$script:photoLog.items[($d0 + '-1760000000000-2.jpg')] = @{ takenAt = ($d0 + 'T10:05:00'); takenSrc = 'upload'; by = @{ email = 'maria.lopez@earthbasics.net'; name = 'Maria Lopez' }; at = ($d0 + 'T15:00:00Z') }
$script:photoLog.days[$dm3] = @{ 'u2' = @{ name = 'Maria Lopez'; text = 'Lime truck two hours late. Pad A passed density.'; at = ($dm3 + 'T22:00:00Z') } }
function PhotoLog-Json { return (ConvertTo-Json -InputObject $script:photoLog -Depth 6 -Compress) }
# Boards of jobs made active in this mock session (code -> board), each seeded with that checklist.
$script:startBoards = @{}
function New-StartBoard($code) {
  $now = (Get-Date).ToUniversalTime().ToString('o'); $me = [pscustomobject]@{ email = 'travis@earthbasics.net'; name = 'Travis Pecoy' }
  $tasks = @($script:startItems | ForEach-Object { [pscustomobject]@{ id = (New-BoardId); text = $_.text; phase = $_.phase; assignee = $null; due = ''; done = $false; doneBy = $null; doneAt = ''; createdBy = $me; createdAt = $now; updatedAt = $now } })
  return [pscustomobject]@{ id = "board:$code"; type = 'project_board'; code = $code; tasks = $tasks; notes = ''; notesBy = ''; notesAt = ''; minutes = @(); contacts = @(); summary = [pscustomobject]@{ open = $tasks.Count; done = 0; updatedAt = $now; move = 1; parked = 0 }; updatedAt = $now; startChecklistAt = $now; move = 1 }
}
Write-Host "EBCC dev preview on http://localhost:$Port/  root=$Root  (MOCK admin auth)"
while ($listener.IsListening) {
  try {
    $ctx = $listener.GetContext()
    $req = $ctx.Request; $res = $ctx.Response
    $path = [System.Uri]::UnescapeDataString($req.Url.AbsolutePath)
    if ($path -eq '/') { $path = '/index.html' }
    # Dev-only: accept rendered page images (data URLs) and save to scratchpad
    if ($path -eq '/_save' -and $req.HttpMethod -eq 'POST') {
      try {
        $name = $req.QueryString['name'] -replace '[^a-zA-Z0-9._-]', ''
        if (-not $name) { $name = 'page.png' }
        $reader = New-Object IO.StreamReader($req.InputStream)
        $dataUrl = $reader.ReadToEnd(); $reader.Close()
        $b64 = $dataUrl.Substring($dataUrl.IndexOf(',') + 1)
        $outDir = Join-Path $env:TEMP 'ebcc-pdf-pages'
        New-Item -ItemType Directory -Force -Path $outDir | Out-Null
        [IO.File]::WriteAllBytes((Join-Path $outDir $name), [Convert]::FromBase64String($b64))
        $res.StatusCode = 200
        $ok = [Text.Encoding]::UTF8.GetBytes('saved')
        $res.OutputStream.Write($ok,0,$ok.Length); $res.Close(); continue
      } catch { try { $res.StatusCode = 500; $res.Close() } catch {}; continue }
    }
    if ($path -eq '/_mapfolder') {
      $mf = [string]$req.QueryString['f']; $mn = [string]$req.QueryString['n']
      if ($mf) { foreach ($k in @($script:mapFolder.Keys)) { if (-not $mn -or $mn -eq $k) { $script:mapFolder[$k] = $mf } } }
      $ab = [Text.Encoding]::UTF8.GetBytes(($script:mapFolder | ConvertTo-Json -Compress)); $res.StatusCode = 200; $res.ContentType = 'application/json'
      $res.OutputStream.Write($ab,0,$ab.Length); $res.Close(); continue
    }
    if ($path -eq '/_photo') {
      $pn = [string]$req.QueryString['n']
      if ($script:photoFiles.Contains($pn) -and $script:photoFiles[$pn].bytes) { $raw = $script:photoFiles[$pn].bytes; $res.StatusCode = 200; $res.ContentType = 'image/jpeg' }
      else { $raw = [Text.Encoding]::UTF8.GetBytes('not found'); $res.StatusCode = 404; $res.ContentType = 'text/plain' }
      $res.ContentLength64 = $raw.Length; $res.OutputStream.Write($raw, 0, $raw.Length); $res.Close(); continue
    }
    # How the job book's file list answers, to try the attach picker when it cannot be had:
    # GET /_files?m=ok | fail (a 500) | signin (sent to the sign-in page, as when a sign-in has run out)
    if ($path -eq '/_files') {
      $fm = [string]$req.QueryString['m']; if ($fm) { $script:filesMode = $fm }
      $ab = [Text.Encoding]::UTF8.GetBytes([string]$script:filesMode); $res.StatusCode = 200; $res.ContentType = 'text/plain'
      $res.OutputStream.Write($ab,0,$ab.Length); $res.Close(); continue
    }
    if ($path -eq '/api/project-files' -and $req.HttpMethod -eq 'GET' -and $req.Url.Query -notlike '*name=*' -and $req.Url.Query -notlike '*sas=*' -and $script:filesMode -ne 'ok') {
      if ($script:filesMode -eq 'signin') { $res.Redirect('/login.html'); $res.Close(); continue }
      $ab = [Text.Encoding]::UTF8.GetBytes('{"error":"Server error."}'); $res.StatusCode = 500; $res.ContentType = 'application/json'
      $res.OutputStream.Write($ab,0,$ab.Length); $res.Close(); continue
    }
    # ?on=1: the app finds the sample job's information sheet waiting and reads it in the background
    if ($path -eq '/_warm') {
      $script:warm = ([string]$req.QueryString['on'] -eq '1')
      $b2 = [Text.Encoding]::UTF8.GetBytes('warm=' + $script:warm); $res.ContentType = 'text/plain'; $res.OutputStream.Write($b2, 0, $b2.Length); $res.Close(); continue
    }
    # What "Get people from Clue" answers: GET /_clue?m=ok | stale | none | token
    if ($path -eq '/_dash') {
      $dv = [string]$req.QueryString['on']; if ($dv) { $script:dash = ($dv -eq '1') }
      $dfx = [string]$req.QueryString['facts']; if ($dfx) { $script:dashSample = ($dfx -eq 'sample') }
      $dhx = [string]$req.QueryString['hours']; if ($dhx) { $script:dashHours = ($dhx -eq '1') }
      $ab = [Text.Encoding]::UTF8.GetBytes('dash=' + $script:dash); $res.StatusCode = 200; $res.ContentType = 'text/plain'
      $res.OutputStream.Write($ab,0,$ab.Length); $res.Close(); continue
    }
    if ($path -eq '/_clue') {
      $cm = [string]$req.QueryString['m']; if ($cm) { $script:clueMode = $cm }
      $ab = [Text.Encoding]::UTF8.GetBytes([string]$script:clueMode); $res.StatusCode = 200; $res.ContentType = 'text/plain'
      $res.OutputStream.Write($ab,0,$ab.Length); $res.Close(); continue
    }
    if ($path -eq '/_sched') {
      $sv = [string]$req.QueryString['s']
      if ($sv) { $script:sched = @(); if ($sv -ne 'none') { $script:sched = @($sv -split ',') } }
      $ab = [Text.Encoding]::UTF8.GetBytes((ConvertTo-Json -InputObject @($script:sched) -Compress)); $res.StatusCode = 200; $res.ContentType = 'application/json'
      $res.OutputStream.Write($ab,0,$ab.Length); $res.Close(); continue
    }
    if ($path -eq '/_authmode') {
      $m = [string]$req.QueryString['m']; if ($m) { $script:authMode = $m }
      $ab = [Text.Encoding]::UTF8.GetBytes($script:authMode); $res.StatusCode = 200; $res.ContentType = 'text/plain'
      $res.OutputStream.Write($ab,0,$ab.Length); $res.Close(); continue
    }
    if ($script:authMode -ne 'ok' -and ($path -eq '/.auth/me' -or $path -eq '/api/me' -or $path -like '/.auth/login/*')) {
      $code = 200; $ctype = 'application/json'; $loc = ''
      $principal = '{"clientPrincipal":{"identityProvider":"aad","userId":"dev-admin","userDetails":"travis@earthbasics.net","userRoles":["anonymous","authenticated"],"claims":[{"typ":"name","val":"Travis Pecoy"}]}}'
      if ($path -like '/.auth/login/*') {
        # A fresh sign-in: 'flaky' heals on it, the other modes stay broken.
        if ($script:authMode -eq 'flaky') { $script:authMode = 'ok' }
        $code = 302; $loc = '/'; $body = ''
      } elseif ($path -eq '/.auth/me') {
        $body = if ($script:authMode -eq 'signedout') { '{"clientPrincipal":null}' } else { $principal }
      } else {
        switch ($script:authMode) {
          'html'   { $ctype = 'text/html'; $body = '<!DOCTYPE html><html><body>Sign in with Microsoft</body></html>' }
          'err500' { $code = 500; $ctype = 'text/plain'; $body = 'Backend call failure' }
          default  { $code = 401; $body = '{"authenticated":false}' }
        }
      }
      $ab = [Text.Encoding]::UTF8.GetBytes($body); $res.StatusCode = $code; $res.ContentType = $ctype
      if ($loc) { $res.RedirectLocation = $loc }
      $res.OutputStream.Write($ab,0,$ab.Length); $res.Close(); continue
    }
    if ($path -like '/api/*' -or $path -like '/.auth/*') {
      $json = '{"ok":true}'
      if ($path -eq '/api/ticket-number') {
        $ticketCounter++
        $json = '{"number":' + $ticketCounter + '}'
      } elseif ($path -eq '/api/push') {
        # phone notifications: a made-up key (a real P-256 point, from RFC 8291); nothing is sent
        $json = if ($req.HttpMethod -eq 'POST') { '{"ok":true,"sent":true,"devices":1}' } else { '{"publicKey":"BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4","devices":0}' }
      } elseif ($path -eq '/api/send-ewt') {
        # like the server: attached, with one named *big* going as a link and one named *gone* stopping it
        $re = New-Object IO.StreamReader($req.InputStream); $eb = ($re.ReadToEnd() | ConvertFrom-Json); $re.Close()
        $script:lastEwt = $eb.ticket
        $ea = @(); if ($eb.ticket.PSObject.Properties['attachments']) { $ea = @($eb.ticket.attachments | Where-Object { $_ }) }
        $big = @($ea | Where-Object { $_.name -like '*big*' } | ForEach-Object { '"' + $_.name + '"' }); $gone = @($ea | Where-Object { $_.name -like '*gone*' } | ForEach-Object { '"' + $_.name + '"' })
        $json = if ($gone.Count) { '{"ok":false,"reason":"attachment-missing","missing":[' + ($gone -join ',') + ']}' } else { '{"ok":true,"sent":true,"attached":' + ($ea.Count - $big.Count) + ',"linked":[' + ($big -join ',') + ']}' }
      } elseif ($path -eq '/api/send-production') {
        $json = '{"ok":true,"sent":true,"recipients":["travis@earthbasics.net"],"archived":true}'
      } elseif ($path -eq '/api/send-jha') {
        $json = '{"ok":true,"sent":true,"recipients":["travis@earthbasics.net"],"archived":true,"pdfBlob":"dev-admin/jha-26-292-03-2026-08-26-999.pdf"}'
      } elseif ($path -eq '/api/send-toolbox') {
        $json = '{"ok":true,"sent":true,"recipients":["travis@earthbasics.net"],"archived":true,"pdfBlob":"dev-admin/toolbox-26-292-03-2026-09-16-1.pdf"}'
      } elseif ($path -eq '/api/send-incident') {
        $siReader = New-Object IO.StreamReader($req.InputStream); $siBody = $siReader.ReadToEnd(); $siReader.Close()
        $script:lastIncidentSend = $siBody
        if ($siBody -like '*"mode":"number"*') { $json = '{"ok":true,"number":"IR-26-009"}' } else {
        $json = '{"ok":true,"number":"IR-26-009","onAccount":true,"sent":true,"recipients":["chris@earthbasics.net","amber@earthbasics.net","travis@earthbasics.net"],"archived":true,"pdfBlob":"dev-admin/incident-26-292-03-2026-09-15-1.pdf","photoBlobs":[{"path":"dev-admin/incident-26-292-03-2026-09-15-1-1.jpg"},{"path":"dev-admin/incident-26-292-03-2026-09-15-1-2.jpg"}],"photosArchived":2,"photosAttached":2}' }
      } elseif ($path -eq '/api/incident-update') {
        # Append-only follow-up log: echo the posted text back as a server-stamped entry
        $reader = New-Object IO.StreamReader($req.InputStream); $bodyTxt = $reader.ReadToEnd(); $reader.Close()
        $m = [regex]::Match($bodyTxt, '"text":"((?:[^"\\]|\\.)*)"')
        $txt = if ($m.Success) { $m.Groups[1].Value } else { 'mock entry' }
        $nowIso = [DateTime]::UtcNow.ToString('yyyy-MM-ddTHH:mm:ss.fffZ')
        $new = '{"id":"u_mock' + [DateTime]::Now.Ticks + '","ts":"' + $nowIso + '","by":"Travis Pecoy","byEmail":"travis@earthbasics.net","text":"' + $txt + '"}'
        $old = '{"id":"u_first","ts":"2026-09-14T15:10:00.000Z","by":"Amber Office","byEmail":"amber@earthbasics.net","text":"Driver retrained on backing procedure. Spotter now required on the haul road."}'
        $json = '{"ok":true,"update":' + $new + ',"updates":[' + $old + ',' + $new + ']}'
      } elseif ($path -eq '/api/send-trucking') {
        $json = '{"ok":true,"sent":true,"recipients":["travis@earthbasics.net"],"archived":true,"photosArchived":2,"photosAttached":2}'
      } elseif ($path -eq '/api/send-load-count') {
        $json = '{"ok":true,"sent":true,"recipients":["office@earthbasics.net"],"archived":true}'
      } elseif ($path -eq '/api/ewt-pdf' -and $req.HttpMethod -eq 'POST') {
        $json = '{"ok":true,"path":"dev-admin/mock-' + [DateTime]::Now.Ticks + '.pdf"}'
      } elseif ($path -eq '/api/project-records' -and $req.HttpMethod -eq 'POST') {
        $json = '{"ok":true,"copied":3,"skipped":1,"missing":0,"more":false}'
      } elseif ($path -eq '/api/project-records') {
        if ($req.Url.Query -like '*code=26-292-03*') {
          $json = '{"jha":[' +
            '{"id":"j1","owner":"u2","ownerName":"Maria Lopez","date":"' + $dm1 + '","sent":true,"sentTs":"' + $dm1 + 'T13:00:00Z","emailedTo":["travis@earthbasics.net"],"pdfUrl":"/icons/logo.png","preparedBy":"Maria Lopez","contractor":"Earth Basics","description":"Fine grade pad, lime prep","hazards":["Heavy equipment","Dust"],"steps":3,"total":6,"signedCount":6,"injuredCount":0},' +
            '{"id":"j2","owner":"u2","ownerName":"Maria Lopez","date":"' + $dm3 + '","sent":false,"sentTs":"' + $dm3 + 'T13:00:00Z","emailedTo":[],"pdfUrl":null,"preparedBy":"Maria Lopez","contractor":"Earth Basics","description":"Haul road, water truck","hazards":["Traffic"],"steps":2,"total":5,"signedCount":4,"injuredCount":1}' +
            '],"talks":[{"id":"tb1","owner":"u2","ownerName":"Maria Lopez","date":"' + $dm3 + '","sent":true,"sentTs":"' + $dm3 + 'T12:00:00Z","emailedTo":["travis@earthbasics.net"],"pdfUrl":"/icons/logo.png","leader":"Maria Lopez","topics":["Heat illness","PPE"],"comments":"Hydrate","attendees":7,"signedCount":7}],' +
            '"incidents":[{"id":"ir1","owner":"u3","ownerName":"Ben Carter","date":"2026-10-12","sent":true,"sentTs":"2026-10-12T22:00:00Z","emailedTo":["travis@earthbasics.net"],"pdfUrl":"/icons/logo.png","time":"14:30","type":"Near Miss","reporter":"Ben Carter","involved":"Jose R.","location":"North lot","desc":"Scraper backed toward the water truck","injury":"","action":"Spotter assigned","witnesses":"","photoCount":2,"photoUrls":["/icons/logo.png","/icons/logo.png"],"thumb":"","updates":[{"ts":"2026-10-13T15:00:00.000Z","by":"Ben Carter","text":"Backup alarm on the scraper replaced."},{"ts":"2026-10-15T20:30:00.000Z","by":"Travis Pecoy","text":"Reviewed at the Thursday safety meeting."}]}],' +
            '"generatedAt":"' + $d0 + 'T00:00:00Z"}'
        } else { $json = '{"jha":[],"talks":[],"incidents":[],"generatedAt":"' + $d0 + 'T00:00:00Z"}' }
      } elseif ($path -eq '/api/schedule-assist') {
        $d1 = (Get-Date).AddDays(3).ToString('yyyy-MM-dd'); $d2 = (Get-Date).AddDays(23).ToString('yyyy-MM-dd')
        $json = '{"ok":true,"project":{"code":"26-292-03","name":"PROSPER RETAIL"},"summary":"Two CAT657 scrapers, a D6 dozer and a water truck go to Prosper Retail for three weeks starting ' + $d1 + ', with Gabriel Arriaga on the D6.","questions":["Who runs the scrapers?"],"entries":[{"kind":"machine","name":"Scraper: CAT657","qty":2,"start":"' + $d1 + '","end":"' + $d2 + '","note":"","linkName":""},{"kind":"machine","name":"Dozer: CAT D6","qty":1,"start":"' + $d1 + '","end":"' + $d2 + '","note":"","linkName":""},{"kind":"machine","name":"Water Truck","qty":1,"start":"' + $d1 + '","end":"' + $d2 + '","note":"","linkName":""},{"kind":"person","name":"Gabriel Arriaga","qty":1,"start":"' + $d1 + '","end":"' + $d2 + '","note":"","linkName":"Dozer: CAT D6"},{"kind":"material","name":"Lime","qty":1,"amount":"400 tons","start":"' + $d1 + '","end":"","note":"north lot","linkName":""},{"kind":"scope","name":"Mass grading","qty":1,"amount":"","start":"' + $d1 + '","end":"' + $d2 + '","note":"","linkName":""}]}'
      } elseif ($path -eq '/api/project-photos' -and $req.HttpMethod -eq 'POST') {
        $rp = New-Object IO.StreamReader($req.InputStream, [Text.Encoding]::UTF8); $pb2 = ($rp.ReadToEnd() | ConvertFrom-Json); $rp.Close()
        $me2 = @{ email = 'travis@earthbasics.net'; name = 'Travis Pecoy' }; $now2 = (Get-Date).ToUniversalTime().ToString('o')
        if ($pb2.mode -eq 'setDay') {
          $dk = [string]$pb2.day
          if (-not $script:photoLog.days.ContainsKey($dk)) { $script:photoLog.days[$dk] = @{} }
          if ([string]$pb2.text) { $script:photoLog.days[$dk]['dev-admin'] = @{ name = 'Travis Pecoy'; text = [string]$pb2.text; at = $now2 } } else { $script:photoLog.days[$dk].Remove('dev-admin') }
          if ($script:photoLog.days[$dk].Count -eq 0) { $script:photoLog.days.Remove($dk) }
        } else {
          $nm2 = if ($pb2.mode -eq 'add') { [string]$pb2.photo.name } else { [string]$pb2.name }
          if ($pb2.mode -eq 'remove') { $script:photoLog.items.Remove($nm2) }
          else {
            if (-not $script:photoLog.items.ContainsKey($nm2)) { $script:photoLog.items[$nm2] = @{ by = $me2; at = $now2 } }
            $it2 = $script:photoLog.items[$nm2]
            if ($pb2.mode -eq 'add') {
              $it2.takenAt = [string]$pb2.photo.takenAt; $it2.takenSrc = [string]$pb2.photo.takenSrc
              if ($pb2.photo.lat -ne $null) { $it2.lat = [double]$pb2.photo.lat; $it2.lng = [double]$pb2.photo.lng; $it2.pin = 'gps' }
              if ($pb2.photo.PSObject.Properties['orig'] -and $pb2.photo.orig) { $it2.orig = [string]$pb2.photo.orig }
            } elseif ($pb2.mode -eq 'setPin') {
              if ($pb2.lat -eq $null) { $it2.Remove('lat'); $it2.Remove('lng'); $it2.Remove('pin') } else { $it2.lat = [double]$pb2.lat; $it2.lng = [double]$pb2.lng; $it2.pin = 'placed' }
            } elseif ($pb2.mode -eq 'setNote') { if ([string]$pb2.note) { $it2.note = [string]$pb2.note } else { $it2.Remove('note') } }
          }
        }
        $json = '{"ok":true,"log":' + (PhotoLog-Json) + '}'
      } elseif ($path -eq '/api/project-photos') {
        if ($req.Url.Query -like '*code=26-292-03*') { $json = '{"log":' + (PhotoLog-Json) + '}' } else { $json = '{"log":{"items":{},"days":{}}}' }
      } elseif ($path -eq '/api/checklists' -and $req.HttpMethod -eq 'POST') {
        $rt = New-Object IO.StreamReader($req.InputStream, [Text.Encoding]::UTF8); $tb = ($rt.ReadToEnd() | ConvertFrom-Json); $rt.Close()
        $script:tpl[[string]$tb.state][[string]$tb.list] = @($tb.items | ForEach-Object { [string]$_ })
        $script:tplUpdated[[string]$tb.state] = @{ at = (Get-Date).ToUniversalTime().ToString('o'); by = 'Travis Pecoy'; list = [string]$tb.list }
        $json = '{"ok":true,' + (Tpl-Json) + '}'
      } elseif ($path -eq '/api/checklists') {
        $json = '{' + (Tpl-Json) + '}'
      } elseif ($path -eq '/api/dashboard') {
        $dc = 200
        if (-not $script:dash) { $dc = 403; $dj = '{"error":"The CEO Dashboard is for executives only."}' }
        elseif ($req.HttpMethod -eq 'POST') {
          $dr = New-Object IO.StreamReader($req.InputStream, [Text.Encoding]::UTF8); $dp = $dr.ReadToEnd(); $dr.Close()
          if ($dp -match '"mode"\s*:\s*"goals"') { $script:dashGoals = $dp; $dj = '{"ok":true,"years":2}' }
          elseif ($dp -match '"mode"\s*:\s*"refresh"') { $script:dashAsked = (Get-Date).ToUniversalTime(); $dj = '{"ok":true,"at":"' + $script:dashAsked.ToString('o') + '"}' }
          elseif ($dp -match '"mode"\s*:\s*"hours"') { $script:dashHours = $true; $dj = '{"ok":true,"more":false,"machines":10,"unmatched":1}' }
          else { $dj = '{"ok":true,"asOf":"2026-12-21","jobs":5,"months":24}' }
        }
        else {
          $env:DASH_GOALS = $script:dashGoals
          if ($script:dashAsked -and ((Get-Date).ToUniversalTime() - $script:dashAsked).TotalSeconds -ge 20) { $script:dashLoaded = (Get-Date).ToUniversalTime(); $script:dashAsked = $null }
          $env:DASH_ASKED = $(if ($script:dashAsked) { $script:dashAsked.ToString('o') } else { '' })
          $env:DASH_LOADED = $script:dashLoaded.ToString('o')
          $env:DASH_HOURS = $(if ($script:dashHours) { '1' } else { '0' })
          $local = $(if ($script:dashSample) { '' } else { Join-Path (Get-Location) '.claude\dashboard-facts.local.json' })
          $dj = (& $script:dashNode (Join-Path (Get-Location) 'dev\dashboard\mock-view.js') ([string]$req.QueryString['scope']) $local | Out-String)
        }
        $ab = [Text.Encoding]::UTF8.GetBytes($dj); $res.StatusCode = $dc; $res.ContentType = 'application/json'
        $res.OutputStream.Write($ab, 0, $ab.Length); $res.Close(); continue
      } elseif ($path -eq '/api/equipment' -and $req.HttpMethod -eq 'POST') {
        # Sync equipment from Clue; follows /_clue?m= : ok | stale | none | token
        $ro = New-Object IO.StreamReader($req.InputStream); $eb = ($ro.ReadToEnd() | ConvertFrom-Json); $ro.Close()
        $first = ($script:fleet.Count -eq 0)
        $add = if ($first) { ConvertTo-Json -InputObject @($script:fleetAll) -Depth 4 -Compress } else { '[]' }
        $gone = if ($first) { '[]' } else { '[{"id":"9","name":"613-02","make":"CAT","model":"613C","year":"2004","type":"Scraper","cls":"","div":"Texas"}]' }
        $plan = '{"found":10,"add":' + $add + ',"gone":' + $gone + ',"changed":[],"same":' + $(if ($first) { 0 } else { 10 }) + ',"left":{"other":[{"type":"On-road / Light","n":64},{"type":"Trailer","n":22},{"type":"Attachment","n":9}],"doubles":2,"unused":1}}'
        $none = '{"found":10,"add":[],"gone":[],"changed":[],"same":10,"left":{"other":[{"type":"On-road / Light","n":64}],"doubles":0,"unused":0}}'
        $cc = 200
        if ($script:clueMode -eq 'token') { $cc = 503; $cj = '{"error":"The database refused the token. Check CLUE_TOKEN_NAME and CLUE_TOKEN in the app''s Azure settings."}' }
        elseif ($script:clueMode -eq 'none') { $cj = '{"ok":true,"dryRun":true,"sig":"e0","clue":' + $none + '}' }
        elseif ($eb.PSObject.Properties['dryRun'] -and $eb.dryRun) { $cj = '{"ok":true,"dryRun":true,"sig":"e1","clue":' + $plan + '}' }
        elseif ($script:clueMode -eq 'stale') { $script:clueMode = 'ok'; $cj = '{"ok":true,"stale":true,"sig":"e2","clue":' + $plan + '}' }
        else {
          $script:fleet = @($script:fleetAll); $script:fleetAt = (Get-Date).ToUniversalTime().ToString('o')
          $cj = '{"ok":true,"sig":"e1","clue":' + $plan + ',"done":{"added":' + $(if ($first) { 10 } else { 0 }) + ',"removed":' + $(if ($first) { 0 } else { 1 }) + ',"changed":0},' + (Fleet-Json) + '}'
        }
        $ab = [Text.Encoding]::UTF8.GetBytes($cj); $res.StatusCode = $cc; $res.ContentType = 'application/json'
        $res.OutputStream.Write($ab, 0, $ab.Length); $res.Close(); continue
      } elseif ($path -eq '/api/equipment') {
        $json = '{' + (Fleet-Json) + '}'
      } elseif ($path -eq '/api/operators' -and $req.HttpMethod -eq 'POST') {
        $ro = New-Object IO.StreamReader($req.InputStream); $ob = ($ro.ReadToEnd() | ConvertFrom-Json); $ro.Close()
        if ($ob.mode -eq 'clue') {
          # what the Clue people preview answers follows /_clue?m= : ok | stale | none | token (an error)
          $plan = '{"found":6,"added":[{"name":"Gale Example","title":"GPS Technician","state":"CA"},{"name":"Robin Sample","title":"Operator","state":"TX"}],"updated":[{"name":"Ben Carter","fields":["cell","state"],"as":"Ben Allen Carter"}],"off":[{"name":"Maria Lopez"}],"unchanged":2,"keptOff":["Sky Placeholder"],"unsure":[{"name":"Jo Test / Jo Q Test","why":"either could be Jo Test on the list"}],"titles":[{"title":"Operator","n":4,"take":true},{"title":"GPS Technician","n":2,"take":true},{"title":"Mechanic","n":9,"take":false},{"title":"","n":3,"take":false}]}'
          $none = '{"found":6,"added":[],"updated":[],"off":[],"unchanged":6,"keptOff":[],"unsure":[],"titles":[{"title":"Operator","n":6,"take":true}]}'
          $cc = 200; $ctype = 'application/json'
          $cells = '"cells":{"found":[{"id":"u2","name":"Maria Lopez","phone":"(214) 555-0101","title":"Foreman"},{"id":"dev-admin","name":"Travis Pecoy","phone":"(214) 555-0177","title":"Fleet Manager","as":"Travis J Pecoy"}],"same":0,"kept":[],"missing":[{"name":"Ben Carter","why":"not found in Clue"}],"pms":[{"name":"Pam Sample","state":"TX"}]},'
          $plan = '{' + $cells + $plan.Substring(1)
          if ($script:clueMode -eq 'token') { $cc = 503; $cj = '{"error":"The database refused the token. Check CLUE_TOKEN_NAME and CLUE_TOKEN in the app''s Azure settings."}' }
          elseif ($script:clueMode -eq 'none') { $cj = '{"ok":true,"dryRun":true,"sig":"s0","clue":' + $none + ',' + (Ops-Json) + '}' }
          elseif ($ob.PSObject.Properties['dryRun'] -and $ob.dryRun) { $cj = '{"ok":true,"dryRun":true,"sig":"s1","clue":' + $plan + ',' + (Ops-Json) + '}' }
          elseif ($script:clueMode -eq 'stale') { $script:clueMode = 'ok'; $cj = '{"ok":true,"stale":true,"sig":"s2","clue":' + $plan + ',' + (Ops-Json) + '}' }
          else {
            $script:ops = @($script:ops) + [pscustomobject]@{ id = 'opc1'; name = 'Robin Sample'; rating = ''; state = 'TX'; title = 'Operator'; phone = ''; email = ''; src = 'clue' }
            $cj = '{"ok":true,"sig":"s1","clue":' + $plan + ',' + (Ops-Json) + '}'
          }
          $ab = [Text.Encoding]::UTF8.GetBytes($cj); $res.StatusCode = $cc; $res.ContentType = $ctype
          $res.OutputStream.Write($ab, 0, $ab.Length); $res.Close(); continue
        }
        if ($ob.mode -eq 'upsert') {
          $o = $ob.operator; $cur = $null; if ($o.id) { $cur = $script:ops | Where-Object { $_.id -eq $o.id } }
          if ($cur) { foreach ($k in 'name', 'rating', 'state', 'title', 'phone', 'email') { $cur.$k = [string]$o.$k }; if ($o.active -eq $false) { $cur | Add-Member -NotePropertyName active -NotePropertyValue $false -Force } else { $cur.PSObject.Properties.Remove('active') } }
          else { $script:ops = @($script:ops) + [pscustomobject]@{ id = ('op' + (New-BoardId)); name = [string]$o.name; rating = [string]$o.rating; state = [string]$o.state; title = [string]$o.title; phone = [string]$o.phone; email = [string]$o.email; src = 'manual' } }
        } elseif ($ob.mode -eq 'remove') { $script:ops = @($script:ops | Where-Object { $_.id -ne $ob.id }) }
        $json = '{"ok":true' + ',' + (Ops-Json) + '}'
      } elseif ($path -eq '/api/operators') {
        $json = '{' + (Ops-Json) + '}'
      } elseif ($path -eq '/api/project-board' -and $req.HttpMethod -eq 'GET') {
        if ($req.Url.Query -like '*code=26-292-03*') { $json = '{"board":' + (Board-Json) + ',"foreman":{"name":"Maria Lopez","email":"maria.lopez@earthbasics.net","phone":"214-555-0101","title":"Foreman"}}' }
        elseif ($script:startBoards.ContainsKey([string]$req.QueryString['code'])) { $json = '{"board":' + (ConvertTo-Json -InputObject $script:startBoards[[string]$req.QueryString['code']] -Depth 10 -Compress) + '}' }
        else { $code = ($req.QueryString['code']); $json = '{"board":{"id":"board:' + $code + '","type":"project_board","code":"' + $code + '","tasks":[],"notes":"","notesBy":"","notesAt":"","minutes":[],"contacts":[],"summary":{"open":0,"done":0,"updatedAt":""},"updatedAt":""}}' }
      } elseif ($path -eq '/api/project-board' -and $req.HttpMethod -eq 'POST') {
        $rb = New-Object IO.StreamReader($req.InputStream); $bb = $rb.ReadToEnd(); $rb.Close()
        $b = $bb | ConvertFrom-Json
        $now = (Get-Date).ToUniversalTime().ToString('o'); $me = [pscustomobject]@{ email = 'travis@earthbasics.net'; name = 'Travis Pecoy' }
        $added = $null
        # A job made active in this session has its own board: work on that one, then put the sample back.
        $mainBoard = $script:board; $own = $script:startBoards.ContainsKey([string]$b.code)
        if ($own) { $script:board = $script:startBoards[[string]$b.code] }
        switch ($b.mode) {
          'upsertTask' {
            $t = $b.task; $cur = $null; if ($t.id) { $cur = $script:board.tasks | Where-Object { $_.id -eq $t.id } }
            if ($cur) { $cur.text = $t.text; $cur.phase = $t.phase; $cur.assignee = $t.assignee; $cur.due = $t.due; $cur.updatedAt = $now }
            else {
              $nt = [pscustomobject]@{ id = (New-BoardId); text = $t.text; phase = $t.phase; assignee = $t.assignee; due = $t.due; done = $false; doneBy = $null; doneAt = ''; createdBy = $me; createdAt = $now; updatedAt = $now }
              if ($t.PSObject.Properties['date']) { $nt | Add-Member -NotePropertyName date -NotePropertyValue $t.date }
              if ($t.PSObject.Properties['files']) { foreach ($af in @($t.files)) { Att-Add $nt $af $me $now } }
              $script:board.tasks = @($script:board.tasks) + $nt
            }
          }
          'attachFile' { $it = Board-Item $b.target $b.id; if ($it) { Att-Add $it $b.file $me $now } }
          'detachFile' {
            $it = Board-Item $b.target $b.id
            if ($it) { $it | Add-Member -NotePropertyName files -NotePropertyValue @(Att-List $it | Where-Object { -not ($_.name -eq [string]$b.file.name -and $_.folder -eq [string]$b.file.folder) }) -Force }
          }
          'addTemplate' {
            $tpl = $script:moveTpl
            $added = 0
            $want = @($tpl[$b.phase] | ForEach-Object { [pscustomobject]@{ phase = $b.phase; text = $_ } })
            if ($b.phase -eq 'Job start-up') { $want = $script:startItems }
            foreach ($it in $want) {
              $dup = $script:board.tasks | Where-Object { $_.phase -eq $it.phase -and $_.text.ToLower() -eq $it.text.ToLower() }
              if (-not $dup) { $script:board.tasks = @($script:board.tasks) + [pscustomobject]@{ id = (New-BoardId); text = $it.text; phase = $it.phase; assignee = $null; due = ''; done = $false; doneBy = $null; doneAt = ''; createdBy = $me; createdAt = $now; updatedAt = $now }; $added++ }
            }
          }
          'setMove' {
            # The 2nd / 3rd move checklist goes on once per board and move.
            $mvN = [int]$b.move; $added = 0
            $script:board | Add-Member -NotePropertyName move -NotePropertyValue $mvN -Force
            $mvKey = @('1st move', '2nd move', '3rd move')[$mvN - 1]
            if (-not $script:board.PSObject.Properties['moveChecklistAt']) { $script:board | Add-Member -NotePropertyName moveChecklistAt -NotePropertyValue @{} -Force }
            if ($mvN -ge 2 -and -not $script:board.moveChecklistAt.ContainsKey($mvKey)) {
              $script:board.moveChecklistAt[$mvKey] = $now
              foreach ($txt in $script:moveTpl[$mvKey]) {
                $dup = $script:board.tasks | Where-Object { $_.phase -eq $mvKey -and $_.text.ToLower() -eq $txt.ToLower() }
                if (-not $dup) { $script:board.tasks = @($script:board.tasks) + [pscustomobject]@{ id = (New-BoardId); text = $txt; phase = $mvKey; assignee = $null; due = ''; done = $false; doneBy = $null; doneAt = ''; createdBy = $me; createdAt = $now; updatedAt = $now }; $added++ }
              }
            }
          }
          'deleteTask' { $script:board.tasks = @($script:board.tasks | Where-Object { $_.id -ne $b.id }) }
          'toggleTask' { $t = $script:board.tasks | Where-Object { $_.id -eq $b.id }; if ($t) { $t.done = [bool]$b.done; if ($b.done) { $t.doneBy = $me; $t.doneAt = $now } else { $t.doneBy = $null; $t.doneAt = '' }; $t.updatedAt = $now } }
          'setNotes' { $script:board.notes = [string]$b.notes; $script:board.notesBy = $me.name; $script:board.notesAt = $now }
          'upsertMinutes' {
            $e = $b.entry; $cur = $null; if ($e.id) { $cur = $script:board.minutes | Where-Object { $_.id -eq $e.id } }
            if ($cur) { $cur.kind = $e.kind; $cur.date = $e.date; $cur.title = $e.title; $cur.body = $e.body; $cur.updatedAt = $now }
            else { $script:board.minutes = @($script:board.minutes) + [pscustomobject]@{ id = (New-BoardId); kind = $e.kind; date = $e.date; title = $e.title; body = $e.body; createdBy = $me; createdAt = $now; updatedAt = $now } }
          }
          'deleteMinutes' { $script:board.minutes = @($script:board.minutes | Where-Object { $_.id -ne $b.id }) }
          'setContacts' {
            # like the server: contacts that arrived after the form was opened (not in base) are kept
            $keep = @(); if ($b.PSObject.Properties['base']) { $keep = @($script:board.contacts | Where-Object { $cid = $_.id; (@($b.base) -notcontains $cid) -and (@($b.contacts | Where-Object { $_.id -eq $cid }).Count -eq 0) }) }
            $script:board.contacts = @($b.contacts) + $keep
          }
        }
        Board-Recompute
        $extra = ''; if ($added -ne $null) { $extra = ',"added":' + $added }
        # who was emailed about a scope item (api/shared/notify.js); nothing is really sent here
        if ($b.mode -eq 'toggleTask' -and $b.done -and (Board-Item 'task' $b.id).phase -eq 'Scope') { $extra += ',"told":{"kind":"done","to":["Brian Colin","Jason Bowers","Nick Cowles"],"phone":["Brian Colin","Nick Cowles"],"email":["Jason Bowers"],"missed":[],"ok":true}' }
        if ($b.mode -eq 'upsertTask' -and $b.task.phase -eq 'Scope' -and $b.task.assignee) { $wn = '[' + (ConvertTo-Json ([string]$b.task.assignee.name)) + ']'; $bad = $b.task.text -like '*bounce*'
          $extra += ',"told":{"kind":"assigned","to":' + $wn + ',"phone":[],"email":' + $(if ($bad) { '[]' } else { $wn }) + ',"missed":' + $(if ($bad) { $wn } else { '[]' }) + ',"ok":' + $(if ($bad) { 'false' } else { 'true' }) + '}' }
        $json = '{"ok":true,"board":' + (Board-Json) + $extra + '}'
        if ($own) { $script:startBoards[[string]$b.code] = $script:board; $script:board = $mainBoard }
      } elseif ($path -eq '/api/project-contacts') {
        # Contacts copied from the project information sheet (see api/project-contacts). The sample job has
        # one sheet waiting; reading it takes a moment and adds five contacts, once.
        $rc = New-Object IO.StreamReader($req.InputStream); $cb = ($rc.ReadToEnd() | ConvertFrom-Json); $rc.Close()
        $sheetName = 'Project Information Sheet.pdf'
        # what that sheet says about the project itself: fills in an Extra Work Ticket / Load Count
        $sheetInfo = '{"contractor":"Harmonson Builders","address":"1200 Commerce Pkwy","city":"Prosper","state":"TX"}'
        $hasSrc = [bool]$script:board.PSObject.Properties['contactSources']
        if ($cb.mode -eq 'waiting') { $json = if ($script:warm -and -not $hasSrc) { '{"ok":true,"waiting":["26-292-03"]}' } else { '{"ok":true,"waiting":[]}' } }
        elseif ([string]$cb.code -ne '26-292-03') { $json = '{"ok":true,"pending":[],"sources":[],"info":null,"files":0,"reading":false}' }
        elseif ($cb.mode -eq 'read') {
          Start-Sleep -Milliseconds 1500
          $now = (Get-Date).ToUniversalTime().ToString('o'); $addedN = 0
          $sheetPeople = @(
            [pscustomobject]@{ role = 'Owner'; name = 'Ava Brooks'; company = 'Prosper Retail Partners'; phone = '469-555-0123'; email = 'abrooks@prosperretail.example'; note = 'Office 469-555-0100' },
            [pscustomobject]@{ role = 'GC Project Manager'; name = 'Luis Ortega'; company = 'Harmonson Builders'; phone = '214-555-0177'; email = 'lortega@harmonson.example'; note = '400 Commerce St, Dallas TX' },
            [pscustomobject]@{ role = 'GC Superintendent'; name = 'Mike Dawson'; company = 'Harmonson Builders'; phone = '(214) 555-0142'; email = 'mike@harmonson.com'; note = '' },
            [pscustomobject]@{ role = 'Civil Engineer'; name = 'Priya Nair'; company = 'Kimley Example Engineering'; phone = '972-555-0155'; email = 'pnair@kimley.example'; note = '' },
            [pscustomobject]@{ role = 'Geotech'; name = ''; company = 'Alpha Testing'; phone = '972-555-0190'; email = ''; note = 'Call a day ahead for density tests' },
            [pscustomobject]@{ role = 'Surveyor'; name = 'Sam Reyes'; company = 'Reyes Survey'; phone = '817-555-0111'; email = 'sam@reyes.example'; note = '' })
          foreach ($sp in $sheetPeople) {
            $dup = $script:board.contacts | Where-Object { ($sp.name -and $_.name -eq $sp.name) -or (-not $sp.name -and -not $_.name -and $_.company -eq $sp.company) }
            if (-not $dup) { $sp | Add-Member -NotePropertyName id -NotePropertyValue (New-BoardId); $sp | Add-Member -NotePropertyName src -NotePropertyValue 'sheet'; $script:board.contacts = @($script:board.contacts) + $sp; $addedN++ }
          }
          $script:board | Add-Member -NotePropertyName contactSources -NotePropertyValue @([pscustomobject]@{ key = 'x'; name = $sheetName; size = 182000; status = 'done'; at = $now; by = 'Travis Pecoy'; found = 6; added = $addedN; updated = 0 }) -Force
          $json = '{"ok":true,"read":{"name":"' + $sheetName + '","found":6,"added":' + $addedN + ',"updated":0},"pending":0,"info":' + $sheetInfo + ',"board":' + (Board-Json) + '}'
          $script:projects.projects | Where-Object { $_.code -eq '26-292-03' } | ForEach-Object { $_ | Add-Member -NotePropertyName info -NotePropertyValue ($sheetInfo | ConvertFrom-Json) -Force }
        }
        elseif ($hasSrc) { $json = '{"ok":true,"pending":[],"sources":[],"info":' + $sheetInfo + ',"files":1,"reading":false}' }
        else { $json = '{"ok":true,"pending":[{"name":"' + $sheetName + '","size":182000}],"sources":[],"info":null,"files":1,"reading":false}' }
      } elseif ($path -eq '/api/projects' -and $req.HttpMethod -eq 'DELETE') {
        $json = '{"ok":true}'
      } elseif ($path -eq '/api/projects' -and $req.HttpMethod -eq 'POST') {
        $reader2 = New-Object IO.StreamReader($req.InputStream); $pbody = $reader2.ReadToEnd(); $reader2.Close()
        $pb = $null; try { $pb = $pbody | ConvertFrom-Json } catch {}
        $pj = $null; if ($pb -and $pb.PSObject.Properties['code']) { $pj = $script:projects.projects | Where-Object { $_.code -eq [string]$pb.code } | Select-Object -First 1 }
        $pmode = ''; if ($pb -and $pb.PSObject.Properties['mode']) { $pmode = [string]$pb.mode }
        if ($pmode -eq 'clue') {
          # Sync projects from Clue, sample jobs; follows /_clue?m= : ok | stale | none | token
          $cp = '{"add":[{"code":"26-311-03","name":"SAMPLE LOGISTICS PARK","state":"TX"},{"code":"26-310-02","name":"EXAMPLE DISTRIBUTION CENTER BUILDING 4 AND SITE WORK","state":"CA"},{"code":"25-090-03","name":"TEST RETAIL PAD","state":"TX"}],"yards":[{"code":"00-001-02","name":"TX Shop","state":"TX"}],"rename":[{"code":"26-013-03","name":"CORE5 AT PLEASANT RUN","was":"CORE 5 PLEASANT RUN"}],"states":[],"same":3,"closedHere":[{"code":"26-086-03","name":"ACN 6 - SHELL"}],"deleted":[],"twice":[{"code":"25-090-03","names":["TEST RETAIL PAD","TEST RETAIL PH 2"]}],"left":{"closed":214,"yards":6,"noNumber":["OVERHEAD"]}}'
          $c0 = '{"add":[],"rename":[],"states":[],"same":4,"closedHere":[],"deleted":[],"twice":[],"left":{"closed":214,"yards":6,"noNumber":[]}}'
          $cc = 200
          if ($script:clueMode -eq 'token') { $cc = 503; $cj = '{"error":"The database refused the token. Check CLUE_TOKEN_NAME and CLUE_TOKEN in the app''s Azure settings."}' }
          elseif ($script:clueMode -eq 'none') { $cj = '{"ok":true,"dryRun":true,"sig":"p0","clue":' + $c0 + '}' }
          elseif ($pb.PSObject.Properties['dryRun'] -and $pb.dryRun) { $cj = '{"ok":true,"dryRun":true,"sig":"p1","clue":' + $cp + '}' }
          elseif ($script:clueMode -eq 'stale') { $script:clueMode = 'ok'; $cj = '{"ok":true,"stale":true,"sig":"p2","clue":' + $cp + '}' }
          else { $cj = '{"ok":true,"sig":"p1","clue":' + $cp + ',"done":{"added":' + @($pb.add).Count + ',"renamed":' + @($pb.rename).Count + ',"states":0}}' }
          $ab = [Text.Encoding]::UTF8.GetBytes($cj); $res.StatusCode = $cc; $res.ContentType = 'application/json'
          $res.OutputStream.Write($ab, 0, $ab.Length); $res.Close(); continue
        }
        # Like the real server: only the schedule editors for the job's state change a schedule.
        $pstate = ''; if ($pj -and $pj.PSObject.Properties['state']) { $pstate = [string]$pj.state }
        if (@('setSchedule', 'setMoves', 'setDates') -contains $pmode -and ((@($script:sched).Count -eq 0) -or ($pstate -and (@($script:sched) -notcontains $pstate)))) {
          $eb = [Text.Encoding]::UTF8.GetBytes('{"error":"Only the schedule editors for this job''s state can change its schedule."}')
          $res.StatusCode = 403; $res.ContentType = 'application/json'; $res.OutputStream.Write($eb, 0, $eb.Length); $res.Close(); continue
        }
        if ($pmode -eq 'setFuel') { $json = '{"ok":true,"fuelRate":4.44}' }
        elseif ($pmode -eq 'setState') { if ($pj) { $pj | Add-Member -NotePropertyName state -NotePropertyValue ([string]$pb.state) -Force }; $json = '{"ok":true,"state":"' + [string]$pb.state + '"}' }
        elseif ($pmode -eq 'setDates') { $json = '{"ok":true,"start":"2026-10-01","finish":"2026-10-30"}' }
        elseif ($pmode -eq 'setMoves') {
          # saved as sent; one start / finish for the whole job is worked out like the server does
          $mvs = @($pb.moves | ForEach-Object { [pscustomobject]@{ start = [string]$_.start; finish = [string]$_.finish } })
          $starts = @($mvs | Where-Object { $_.start } | ForEach-Object { $_.start } | Sort-Object)
          $openEnded = @($mvs | Where-Object { $_.start -and -not $_.finish }).Count -gt 0
          $fins = @($mvs | Where-Object { $_.finish } | ForEach-Object { $_.finish } | Sort-Object)
          $st0 = ''; if ($starts.Count) { $st0 = $starts[0] }; $fn0 = ''; if ($fins.Count -and -not $openEnded) { $fn0 = $fins[$fins.Count - 1] }
          if ($pj) { $pj | Add-Member -NotePropertyName moves -NotePropertyValue $mvs -Force; $pj | Add-Member -NotePropertyName movesSet -NotePropertyValue $true -Force; $pj | Add-Member -NotePropertyName start -NotePropertyValue $st0 -Force; $pj | Add-Member -NotePropertyName finish -NotePropertyValue $fn0 -Force }
          $json = '{"ok":true,"movesSet":true,"moves":' + (ConvertTo-Json -InputObject $mvs -Compress) + ',"start":"' + $st0 + '","finish":"' + $fn0 + '"}'
        }
        elseif ($pmode -eq 'setRetention') {
          if ($pj) { if ($pb.billed) { $pj | Add-Member -NotePropertyName retentionBilled -NotePropertyValue ([pscustomobject]@{ at = (Get-Date).ToUniversalTime().ToString('o'); by = 'travis@earthbasics.net' }) -Force } else { $pj.PSObject.Properties.Remove('retentionBilled') } }
          $json = if ($pb.billed) { '{"ok":true,"retentionBilled":{"at":"' + (Get-Date).ToUniversalTime().ToString('o') + '","by":"travis@earthbasics.net"}}' } else { '{"ok":true,"retentionBilled":null}' }
        }
        elseif ($pmode -eq 'setForeman') { $json = '{"ok":true,"foreman":{"email":"maria.lopez@earthbasics.net","name":"Maria Lopez"}}' }
        elseif ($pmode -eq 'setActive') {
          # Like the real server: the first time a job goes active its board gets the start-up checklist.
          $pc = [string]$pb.code
          if ($pj) { if ($pb.active) { $pj | Add-Member -NotePropertyName active -NotePropertyValue $true -Force } else { $pj.PSObject.Properties.Remove('active') } }
          if (-not $pb.active) { $json = '{"ok":true,"active":false}' }
          elseif ($script:startBoards.ContainsKey($pc)) { $json = '{"ok":true,"active":true,"checklistAdded":0}' }
          else {
            $script:startBoards[$pc] = New-StartBoard $pc
            $json = '{"ok":true,"active":true,"checklistAdded":' + @($script:startBoards[$pc].tasks).Count + ',"board":' + (ConvertTo-Json -InputObject $script:startBoards[$pc].summary -Compress) + '}'
          }
        }
        elseif ($pmode -eq 'setSchedule') {
          # kept, so a reload shows what was saved
          if ($pj) { $pj | Add-Member -NotePropertyName schedule -NotePropertyValue @($pb.schedule) -Force; $pj | Add-Member -NotePropertyName scheduleSetAt -NotePropertyValue ((Get-Date).ToUniversalTime().ToString('o')) -Force }
          $json = '{"ok":true}'
        }
        else { $json = '{"ok":true,"project":{"code":"NEW","name":"NEW"}}' }
      } elseif ($path -eq '/api/projects') {
        $script:projects.projects[0].board = $script:board.summary
        $json = ConvertTo-Json -InputObject $script:projects -Depth 8 -Compress
      } elseif ($path -eq '/api/project-files' -and $req.HttpMethod -eq 'DELETE') {
        $dn = [string]$req.QueryString['name']; if ($script:photoFiles.Contains($dn)) { $script:photoFiles.Remove($dn) }
        $json = '{"ok":true}'
      } elseif ($path -eq '/api/project-files' -and $req.HttpMethod -eq 'POST') {
        $reader = New-Object IO.StreamReader($req.InputStream); $bodyTxt = $reader.ReadToEnd(); $reader.Close()
        $json = '{"ok":true,"name":"uploaded.pdf"}'
        if ($bodyTxt -notlike '*"folder":"Site Photos"*' -and $bodyTxt -notlike '*"mode":"move"*' -and $bodyTxt -notlike '*"mode":"stage"*') {
          $un = [regex]::Match($bodyTxt, '"name":"([^"]+)"'); $uf = [regex]::Match($bodyTxt, '"folder":"([^"]*)"')
          if ($un.Success -and $un.Groups[1].Value -notlike '*.jpg') { $script:extraFiles[$un.Groups[1].Value] = @{ folder = $(if ($uf.Success) { $uf.Groups[1].Value } else { '' }); size = [int]($bodyTxt.Length * 0.74); at = (Get-Date).ToUniversalTime().ToString('o') } }
        }
        # Moving one of the two sample map files really moves it, so the map's Plans -> Takeoffs change can be tested.
        $mvName = [regex]::Match($bodyTxt, '"name":"([^"]+\.km[lz])"'); $mvTo = [regex]::Match($bodyTxt, '"to":"([^"]*)"')
        if ($bodyTxt -like '*"mode":"move"*' -and $mvName.Success -and $mvTo.Success -and $script:mapFolder.ContainsKey($mvName.Groups[1].Value)) { $script:mapFolder[$mvName.Groups[1].Value] = $mvTo.Groups[1].Value }
        # A site photo: keep the image so the Photos tab and the map can show what was really uploaded.
        if ($bodyTxt -like '*"folder":"Site Photos"*') {
          $pnm = [regex]::Match($bodyTxt, '"name":"([^"]+)"'); $pdat = [regex]::Match($bodyTxt, '"data":"([A-Za-z0-9+/=]+)"')
          if ($pnm.Success -and $pdat.Success) { $script:photoFiles[$pnm.Groups[1].Value] = @{ url = ('/_photo?n=' + [Uri]::EscapeDataString($pnm.Groups[1].Value)); bytes = [Convert]::FromBase64String($pdat.Groups[1].Value); at = (Get-Date).ToUniversalTime().ToString('o') } }
          elseif ($pnm.Success -and $bodyTxt -like '*"mode":"commit"*') { $script:photoFiles[$pnm.Groups[1].Value] = @{ url = '/icons/logo.png'; bytes = $null; at = (Get-Date).ToUniversalTime().ToString('o') } }
        }
        # The job map saves the boring location plan as a JPG: keep it so the map can load it back.
        $nm = [regex]::Match($bodyTxt, '"name":"([^"]+\.jpg)"')
        $at = $bodyTxt.IndexOf('base64,')
        if ($nm.Success -and $at -gt 0) {
          $end = $bodyTxt.IndexOf('"', $at)
          $script:planJpg = [Convert]::FromBase64String($bodyTxt.Substring($at + 7, $end - $at - 7))
          $json = '{"ok":true,"name":"' + $nm.Groups[1].Value + '"}'
        }
      } elseif ($path -eq '/api/job-map' -and $req.HttpMethod -eq 'POST') {
        $reader = New-Object IO.StreamReader($req.InputStream); $bodyTxt = $reader.ReadToEnd(); $reader.Close()
        $jb = $bodyTxt | ConvertFrom-Json
        $g = $script:jobMap.geotech
        if ($jb.mode -eq 'placeBoring') { foreach ($b in $g.borings) { if ($b.id -eq $jb.id) { $b.lat = [double]$jb.lat; $b.lon = [double]$jb.lon; $b.placed = 'manual'; $b | Add-Member -NotePropertyName placedBy -NotePropertyValue 'Travis Pecoy' -Force } } }
        elseif ($jb.mode -eq 'unplaceBoring') { foreach ($b in $g.borings) { if ($b.id -eq $jb.id) { $b.lat = $b.reportLat; $b.lon = $b.reportLon; if ($null -ne $b.reportLat) { $b.placed = 'report' } else { $b.placed = '' } } } }
        elseif ($jb.mode -eq 'setDefault') { $script:jobMap.defaultFile = [pscustomobject]@{ folder = [string]$jb.folder; name = [string]$jb.name } }
        elseif ($jb.mode -eq 'geoClear') { $script:jobMap.geotech = $null }
        elseif ($jb.mode -eq 'setPlan') { $np = ([pscustomobject]@{ id = ('p' + [int]$jb.page); folder = [string]$jb.folder; name = [string]$jb.name; page = [int]$jb.page; w = [int]$jb.w; h = [int]$jb.h; pts = $jb.pts; labels = @($jb.labels); by = 'Travis Pecoy'; at = [DateTime]::UtcNow.ToString('o') }); $keepPlans = @($script:jobMap.plans | Where-Object { $_ -and $_.id -ne $np.id }); $script:jobMap | Add-Member -NotePropertyName plans -NotePropertyValue (@(@($keepPlans + $np) | Sort-Object page)) -Force }
        elseif ($jb.mode -eq 'placeBorings') { foreach ($it in $jb.items) { foreach ($b in $g.borings) { if ($b.id -eq $it.id) { $b.lat = [double]$it.lat; $b.lon = [double]$it.lon; $b.placed = 'auto'; $b | Add-Member -NotePropertyName placedBy -NotePropertyValue 'the boring location plan' -Force } } } }
        elseif ($jb.mode -eq 'planLocate') { $res.StatusCode = 502; $eb = [Text.Encoding]::UTF8.GetBytes('{"error":"Mock: no AI here - the browser test answers planLocate itself."}'); $res.ContentType = 'application/json'; $res.OutputStream.Write($eb, 0, $eb.Length); $res.Close(); continue }
        elseif ($jb.mode -eq 'clearPlan') { $script:jobMap | Add-Member -NotePropertyName plans -NotePropertyValue (@($script:jobMap.plans | Where-Object { $_ -and $_.id -ne [string]$jb.id })) -Force }
        elseif ($jb.mode -eq 'geoStart') { $script:jobMapPolls = 0; $script:jobMap.geotech = [pscustomobject]@{ status = 'preparing'; file = [pscustomobject]@{ folder = [string]$jb.folder; name = [string]$jb.name; size = 900000 }; pageCount = 0; prepared = 0; parts = 0; startedBy = [pscustomobject]@{ email = 'travis@earthbasics.net'; name = 'Travis Pecoy' }; startedAt = [DateTime]::UtcNow.ToString('o'); finishedAt = ''; error = ''; warnings = @(); report = $null; planPages = @(); borings = @() } }
        elseif ($jb.mode -eq 'geoStep' -and $g) { if ($g.parts -eq 0) { $g.pageCount = 64; $g.parts = 3; $g.prepared = 1 } elseif ($g.prepared -lt $g.parts) { $g.prepared = $g.prepared + 1 } else { $g.status = 'reading' } }
        $json = JobMap-Json
      } elseif ($path -eq '/api/job-map' -and $req.Url.Query -like '*planPage=*') {
        # One report page as a PDF. Put a one-page PDF at public/_tmp/plan.pdf to test the boring location plan.
        $pp = Join-Path $Root '_tmp\plan.pdf'
        if (Test-Path $pp) { $raw = [System.IO.File]::ReadAllBytes($pp); $res.StatusCode = 200; $res.ContentType = 'application/pdf' }
        else { $raw = [Text.Encoding]::UTF8.GetBytes('{"error":"Mock: no public/_tmp/plan.pdf to serve."}'); $res.StatusCode = 404; $res.ContentType = 'application/json' }
        $res.ContentLength64 = $raw.Length; $res.OutputStream.Write($raw, 0, $raw.Length); $res.Close(); continue
      } elseif ($path -eq '/api/job-map') {
        if ($req.Url.Query -notlike '*code=26-292-03*') { $json = '{"map":{"code":"x","defaultFile":null,"geotech":null,"updatedAt":""}}' }
        else {
          # a read in progress finishes on the second poll
          if ($script:jobMap.geotech -and $script:jobMap.geotech.status -eq 'reading') { $script:jobMapPolls++; if ($script:jobMapPolls -ge 2) { $keep = $script:jobMap.defaultFile; $script:jobMap = ($script:jobMapDone | ConvertTo-Json -Depth 12 | ConvertFrom-Json); $script:jobMap.defaultFile = $keep } }
          $json = JobMap-Json
        }
      } elseif ($path -eq '/api/project-files' -and $req.HttpMethod -eq 'GET' -and $req.Url.Query -like '*name=Gone*') {
        # A file whose name starts "Gone" is not in the job book, so a dead attachment can be tried.
        $res.StatusCode = 404; $eb = [Text.Encoding]::UTF8.GetBytes('{"error":"Not found."}'); $res.ContentType = 'application/json'; $res.OutputStream.Write($eb, 0, $eb.Length); $res.Close(); continue
      } elseif ($path -eq '/api/project-files' -and $req.Url.Query -like '*name=*' -and $req.Url.Query -notlike '*sas=*') {
        # Raw download (the job map reads KMZ/KML this way). Drop a real takeoff at public/_tmp/sample.kmz to test with it.
        $sample = Join-Path $Root '_tmp\sample.kmz'
        if ($req.Url.Query -like '*.jpg*' -and $script:planJpg) { $raw = $script:planJpg }
        elseif ($req.Url.Query -like '*.kmz*' -and (Test-Path $sample)) { $raw = [System.IO.File]::ReadAllBytes($sample) } else { $raw = [Text.Encoding]::UTF8.GetBytes($script:sampleKml) }
        $res.StatusCode = 200; $res.ContentType = 'application/octet-stream'; $res.ContentLength64 = $raw.Length; $res.OutputStream.Write($raw, 0, $raw.Length); $res.Close(); continue
      } elseif ($path -eq '/api/project-files' -and $req.Url.Query -like '*sas=list*') {
        $pl = @(); foreach ($k in $script:photoFiles.Keys) { $pv = $script:photoFiles[$k]; $pl += ('{"name":' + (ConvertTo-Json $k -Compress) + ',"folder":"Site Photos","size":' + $(if ($pv.bytes) { $pv.bytes.Length } else { 180000 }) + ',"lastModified":"' + $pv.at + '","contentType":"image/jpeg","url":' + (ConvertTo-Json $pv.url -Compress) + '}') }
        $json = '{"files":[' + ($pl -join ',') + ']}'
      } elseif ($path -eq '/api/project-files' -and $req.Url.Query -like '*sas=1*') {
        $json = '{"ok":true,"url":"/icons/logo.png"}'
      } elseif ($path -eq '/api/project-files') {
        $json = '{"files":[{"name":"Harmonson_Logistics_Center_Building_5_Fine_Grade_Takeoff_Rev4_FINAL_2026-08-04.pdf","folder":"Plans","size":2400000,"lastModified":"2026-08-01T10:00:00Z","contentType":"application/pdf"},{"name":"Soils Report.pdf","folder":"Geotech","size":900000,"lastModified":"2026-07-20T10:00:00Z","contentType":"application/pdf"},{"name":"Project Information Sheet.pdf","folder":"Project Information","size":182000,"lastModified":"2026-12-01T10:00:00Z","contentType":"application/pdf"},{"name":"Site Takeoff.kmz","folder":"' + $script:mapFolder['Site Takeoff.kmz'] + '","size":1137166,"lastModified":"2026-11-10T10:00:00Z","contentType":"application/vnd.google-earth.kmz"},{"name":"Erosion Control.kml","folder":"' + $script:mapFolder['Erosion Control.kml'] + '","size":4200,"lastModified":"2026-11-18T10:00:00Z","contentType":"application/vnd.google-earth.kml+xml"},{"name":"Dropped New.pdf","folder":"","size":120000,"lastModified":"2026-08-04T10:00:00Z","contentType":"application/pdf"},{"name":"GC meeting 10-19.pdf","folder":"Meeting Minutes","size":80000,"lastModified":"2026-10-19T10:00:00Z","contentType":"application/pdf"},{"name":"JHA 2026-11-18 - Tony Blood.pdf","folder":"Safety","size":64000,"lastModified":"2026-11-18T13:00:00Z","contentType":"application/pdf"},{"name":"Tailgate Talk 2026-11-18 - Tony Blood - x1y2.pdf","folder":"Safety","size":52000,"lastModified":"2026-11-18T12:40:00Z","contentType":"application/pdf"},{"name":"Incident 2026-11-18 - Injury - a1b2.pdf","folder":"Safety","size":91000,"lastModified":"2026-11-18T22:40:00Z","contentType":"application/pdf"},{"name":"SSSP - Prosper Retail rev2.pdf","folder":"Safety","size":410000,"lastModified":"2026-10-02T15:00:00Z","contentType":"application/pdf"},{"name":"2026-10-20-1-1.jpg","folder":"Site Photos","size":180000,"lastModified":"2026-10-20T10:00:00Z","contentType":"image/jpeg"}' + (Extra-Files-Json) + ']}'
      } elseif ($path -eq '/api/me') {
        $schedJson = '[' + ((@($script:sched) | ForEach-Object { '"' + $_ + '"' }) -join ',') + ']'
        $json = '{"authenticated":true,"userId":"dev-admin","email":"travis@earthbasics.net","name":"Travis Pecoy","role":"' + $(if ($script:dash) { 'executive' } else { 'admin' }) + '","isAdmin":true,"dash":' + $(if ($script:dash) { 'true' } else { 'false' }) + ',"sched":' + $schedJson + '}'
      } elseif ($path -like '/api/records*' -and $req.Url.Query -like '*userId=*') {
        $json = '{"ownerId":"u2","records":{"toolbox_records":{"updatedAt":"2026-09-15T07:30:00Z","data":[{"id":"tbU2A","projectCode":"26-292-03","projectName":"PROSPER RETAIL","date":"2026-09-15","leader":"Gabriel Arriaga","medical":"Baylor Scott & White - Frisco, 5601 Warren Pkwy","topics":{"Be aware of surroundings.":true,"Lift with legs, not your back.":true},"other":"","comments":"Crew asked for more water on the pad.","signoffs":[{"name":"J. Ruiz","sig":"","ts":"2026-09-15T07:10:00Z"},{"name":"M. Lopez","sig":"","ts":"2026-09-15T07:11:00Z"}],"emailedTo":["amber@earthbasics.net"],"sent":true,"sentTs":"2026-09-15T07:30:00Z","pdfBlob":"u2/toolbox-26-292-03-2026-09-15-1.pdf","submittedAt":"2026-09-15T07:29:00Z","createdAt":"2026-09-15T07:00:00Z","updatedAt":"2026-09-15T07:30:00Z"}]},"trucking_sends":{"updatedAt":"2026-09-14T16:10:00Z","data":[{"ts":"2026-09-14T16:10:00Z","date":"2026-09-14","subject":"EBCC Trucking Tickets 2026-09-14","ticketCount":2,"tons":41.5,"tickets":[{"id":"t1","pitTicketNo":"88213","truckNum":"14","commodity":"Flex Base","commodityType":"flex_base","tons":"21.5","yards":"","truckingCo":"Alliance Trucking","jobNum":"26-292-03","date":"2026-09-14","hasPhoto":true},{"id":"t2","pitTicketNo":"88219","truckNum":"22","commodity":"Dirt","commodityType":"dirt","tons":"20","yards":"14","truckingCo":"Alliance Trucking","jobNum":"26-292-03","date":"2026-09-14","hasPhoto":false}],"emailedTo":["office@earthbasics.net"],"sent":true,"pdfBlob":"u2/trucking-2026-09-14-1.pdf","photoBlobs":[{"ticketId":"t1","pitTicketNo":"88213","path":"u2/trucking-2026-09-14-1-1.jpg"}],"photosAttached":1}]},"incident_reports":{"updatedAt":"2026-09-12T10:00:00Z","data":[{"id":"irU2A","projectCode":"26-292-03","projectName":"PROSPER RETAIL","date":"2026-09-12","time":"09:15","reporter":"Gabriel Arriaga","type":"Injury","involved":"R. Benitez","location":"north pad","desc":"Slipped on wet subgrade stepping off the roller.","injury":"Twisted ankle, first aid on site","action":"Iced, sent for eval","witnesses":"","createdAt":"2026-09-12T09:30:00Z","submittedAt":"2026-09-12T10:00:00Z","updatedAt":"2026-09-13T16:00:00Z","updates":[{"id":"u_a1","ts":"2026-09-13T16:00:00.000Z","by":"Gabriel Arriaga","byEmail":"gabriel@earthbasics.net","text":"Clinic visit: sprain, no fracture. Light duty for one week."}]}]},"jha_records":{"updatedAt":"2026-08-25T16:00:00Z","data":[{"id":"jhaU2A","projectCode":"26-292-03","projectName":"PROSPER RETAIL","date":"2026-08-25","contractor":"Earth Basics","preparedBy":"Gabriel Arriaga","description":"Cut/fill north pad","hazards":{"Public Exposure":true,"Underground Utilities":true},"steps":[{"step":"Strip topsoil","hazard":"Dust, equipment traffic","control":"Water truck, spotter"}],"signoffs":[{"name":"J. Ruiz","injured":"no","sig":""},{"name":"M. Lopez","injured":"yes","sig":""}],"emailedTo":["office@earthbasics.net"],"sent":true,"sentTs":"2026-08-25T16:05:00Z","pdfBlob":"u2/jha-26-292-03-2026-08-25-1.pdf","createdAt":"2026-08-25T13:00:00Z","updatedAt":"2026-08-25T16:00:00Z"}]},"lime_posts":{"updatedAt":"2026-08-21T09:00:00Z","data":[{"ts":"2026-08-21T09:00:00Z","state":"TX","rate":33,"areaSqft":50000,"sqyd":5556,"totalLbs":183333,"totalTons":91.7,"exactTrucks":9.17,"trucksToOrder":9,"effectiveRate":32.4,"pctOfSpec":98,"projectCode":"26-292-03","projectName":"PROSPER RETAIL"}]},"flexbase_posts":{"updatedAt":"2026-08-21T09:30:00Z","data":[{"ts":"2026-08-21T09:30:00Z","state":"CA","areaSqft":50000,"depthIn":6,"truckTons":22,"cubicYards":925.9,"totalTons":1666.7,"exactTrucks":75.76,"trucksNeeded":76,"lastTruckTons":16.7,"projectCode":"26-100-03","projectName":"NL35 III PH 1 - SITE & BUILDING 7"}]},"load_count":{"updatedAt":"2026-08-20T09:00:00Z","data":{"meta":{"source":"Riverside Pit","deliveredTo":"Prosper Retail","date":"2026-08-20","checker":"J. Ruiz","contractor":"EBCC","jobNum":"26-292-03"},"trucks":[{"id":"t1","truckTypeId":"super_10","truckNo":"14","name":"Alliance Trucking","loads":[{"in":"06:10","out":"07:02"},{"in":"07:40","out":"08:31"}]},{"id":"t2","truckTypeId":"end_dump","truckNo":"22","name":"Alliance Trucking","loads":[{"in":"06:20","out":"07:15"},{"in":"08:05","out":""}]}]}},"load_count_sends":{"updatedAt":"2026-08-20T15:02:00Z","data":[{"ts":"2026-08-19T15:02:00Z","date":"2026-08-19","source":"Riverside Pit","jobNum":"26-292-03","deliveredTo":"Prosper Retail","trucks":3,"loads":9,"cy":102,"byType":[{"label":"Super 10","trucks":2,"loads":6,"cy":60},{"label":"Semi End Dump","trucks":1,"loads":3,"cy":42}],"emailedTo":["office@earthbasics.net"],"sent":true,"pdfBlob":"u2/loadcount-2026-08-19-111.pdf"},{"ts":"2026-08-20T15:02:00Z","date":"2026-08-20","source":"Riverside Pit","jobNum":"26-292-03","trucks":2,"loads":3,"cy":34,"byType":[{"label":"Super 10","trucks":1,"loads":2,"cy":20},{"label":"Semi End Dump","trucks":1,"loads":1,"cy":14}],"emailedTo":[],"sent":false,"pdfBlob":"u2/loadcount-2026-08-20-123.pdf"}]},"flat_posts":{"updatedAt":"2026-08-03T11:00:00Z","data":[{"ts":"2026-08-03T11:00:00Z","state":"CA","hoursPerDay":8,"sqftPerDay":25000,"jobSqft":100000,"equipQty":2,"items":[{"name":"Compactor: CAT824","qty":1,"costPerDay":2016},{"name":"Labor: Laborer","qty":1,"costPerDay":416}],"totalCost":2432,"costPerSqFt":0.097,"daysToComplete":4}]},"cpy_posts":{"updatedAt":"2026-08-03T09:30:00Z","data":[{"ts":"2026-08-03T09:30:00Z","state":"CA","hoursPerDay":8,"ydPerLoad":26,"yardsToMove":40000,"producerQty":3,"producers":[{"name":"Scraper: CAT657","qty":2,"roundTime":3,"yardsPerDay":3744,"type":"scraper"},{"name":"Rock Truck: CAT 730 (22.9 cy)","qty":1,"roundTime":4,"yardsPerDay":2748,"type":"rock"}],"totalCost":18000,"totalYards":6492,"dirtYards":3744,"rockYards":2748,"costPerYard":2.77,"daysToComplete":6.2}]},"cpy_state":{"updatedAt":"2026-07-14T09:30:00Z","data":{"hoursPerDay":8,"ydPerLoad":28,"yardsToMove":40000,"procShifts":2,"procShiftHours":10,"job":[{"name":"Scraper: CAT657","quantity":2,"rate":466,"producer":true,"roundTime":3},{"name":"Material Processor: Wirtgen SM220","quantity":1,"rate":880,"processor":true,"ydPerHr":250},{"name":"Labor: Foreman","quantity":1,"rate":105}]}},"flat_state":{"updatedAt":"2026-07-14T10:00:00Z","data":{"flatHoursPerDay":8,"flatSqftPerDay":25000,"flatJobSqft":100000,"flatJob":[{"name":"Compactor: CAT824","quantity":1,"rate":210}]}},"ewt_records":{"updatedAt":"2026-07-20T10:00:00Z","data":[{"ts":"2026-07-20T09:00:00Z","ticketNo":"21100","date":"2026-07-19","customer":"Test Co","description":"Broke rock at north pad","signed":true,"pdf":"data:application/pdf;base64,JVBERi0xLjQKJdP0zOEKMSAwIG9iago8PD4+CmVuZG9iagp0cmFpbGVyCjw8Pj4KJSVFT0Y="},{"ts":"2026-08-03T12:00:00Z","ticketNo":"21120","date":"2026-08-03","customer":"Blob Co","printName":"Gabriel Arriaga","description":"Blob-backed ticket","signed":true,"pdf":"","pdfBlob":"u2/21120-2026-08-03-123.pdf"},{"ts":"2026-07-25T09:00:00Z","ticketNo":"21110","date":"2026-07-24","customer":"Lost PDF Co","jobNum":"26-100-03","printName":"Gabriel Arriaga","description":"PDF was lost before reaching storage","signed":true,"pdf":"","labor":[{"desc":"Operator","trade":"OP","reg":"8","ot":"2","sb":""}],"equipment":[{"name":"Scraper: CAT657","hours":"8","sb":""}],"materials":[{"desc":"Base rock","qty":"20","unit":"tons"}]}]},"lime_state":{"updatedAt":"2026-07-14T10:05:00Z","data":{"lime-rate":"33","lime-area":"50000"}},"flexbase_state":{"updatedAt":"2026-07-14T10:06:00Z","data":{"fb-area":"50000","fb-depth":"6","fb-truck-tons":"22"}}}}'
        # Manage Users: an admin deletes or restores one extra work ticket ({ action, ticketNo, date }).
        # The mark is kept until the server stops, and the answer is the person's list of tickets.
        if (-not $script:ewtRemoved) { $script:ewtRemoved = @{} }
        $isPost = $req.HttpMethod -eq 'POST'
        if ($isPost) {
          $reader = New-Object IO.StreamReader($req.InputStream); $bodyTxt = $reader.ReadToEnd(); $reader.Close()
          $act = $null; try { $act = $bodyTxt | ConvertFrom-Json } catch {}
          if ($act -and $act.action) {
            $k = [string]$act.ticketNo + '|' + [string]$act.date
            if ($act.action -eq 'ewt-remove') { $script:ewtRemoved[$k] = (Get-Date).ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ssZ') } else { $script:ewtRemoved.Remove($k) }
          }
        }
        foreach ($k in @($script:ewtRemoved.Keys)) {
          $p = $k.Split('|'); $find = '"ticketNo":"' + $p[0] + '","date":"' + $p[1] + '"'
          $json = $json.Replace($find, $find + ',"removed":{"at":"' + $script:ewtRemoved[$k] + '","by":"Travis Pecoy"}')
        }
        if ($isPost) {
          $m = [regex]::Match($json, '"ewt_records":\{"updatedAt":"[^"]*","data":(\[.*?\])\},"lime_state"')
          $json = '{"ok":true,"updatedAt":"2026-08-07T10:00:00Z","data":' + $(if ($m.Success) { $m.Groups[1].Value } else { '[]' }) + '}'
        }
      } elseif ($path -like '/api/records*' -and $req.HttpMethod -eq 'POST') {
        # Echo a merged drafts reply: the pushed list plus one server-only draft
        $reader = New-Object IO.StreamReader($req.InputStream); $bodyTxt = $reader.ReadToEnd(); $reader.Close()
        if ($bodyTxt -like '*"ewt_drafts"*') {
          $m = [regex]::Match($bodyTxt, '"data":(\[.*\])\s*}\s*$')
          $arr = if ($m.Success) { $m.Groups[1].Value } else { '[]' }
          $extra = '{"id":"dSERVERONLY","savedAt":"2026-08-07T09:00:00Z","ticket":{"customer":"Merged From Server","jobNum":"26-013-03","labor":[],"equipment":[],"materials":[]}}'
          $arr = if ($arr -eq '[]') { '[' + $extra + ']' } else { $arr.Substring(0, $arr.Length - 1) + ',' + $extra + ']' }
          $json = '{"ok":true,"updatedAt":"2026-08-07T10:00:00Z","data":' + $arr + '}'
        } elseif ($bodyTxt -like '*"saved_contacts"*') {
          # Saved contacts: merged by address (the newer entry wins) and kept until the server stops.
          # The first push is answered with three addresses "from past reports", as the real first fill does.
          $by = @{}
          foreach ($c in @($script:contacts)) { if ($c -and $c.e) { $by[[string]$c.e] = $c } }
          $in = $null; try { $in = ($bodyTxt | ConvertFrom-Json).data } catch {}
          foreach ($c in @($in)) { if ($c -and $c.e -and (-not $by.ContainsKey([string]$c.e) -or [string]$c.at -gt [string]$by[[string]$c.e].at)) { $by[[string]$c.e] = $c } }
          if (-not $script:contactsSeeded) {
            $script:contactsSeeded = $true
            foreach ($e in @('super@example-gc.com', 'pm@example-gc.com', 'office@earthbasics.net')) { if (-not $by.ContainsKey($e)) { $by[$e] = [pscustomobject]@{ e = $e; at = '2026-12-01T10:00:00.000Z' } } }
          }
          $script:contacts = @($by.Keys | Sort-Object | ForEach-Object { $by[$_] })
          $list = (@($script:contacts) | ForEach-Object { '{"e":"' + $_.e + '","at":"' + $_.at + '"' + $(if ($_.gone) { ',"gone":true' } else { '' }) + '}' }) -join ','
          $json = '{"ok":true,"updatedAt":"2026-08-07T10:00:00Z","data":[' + $list + ']}'
        } else { $json = '{"ok":true,"updatedAt":"2026-08-07T10:00:00Z"}' }
      } elseif ($path -like '/api/records*') {
        # "Laptop" drafts already on the server for the signed-in user
        $json = '{"ownerId":"dev-admin","records":{"incident_reports":{"updatedAt":"2026-09-13T15:00:00Z","data":[{"id":"irSRV1","projectCode":"26-292-03","projectName":"PROSPER RETAIL","date":"2026-09-13","time":"14:20","reporter":"Travis Pecoy","type":"Near Miss","involved":"J. Ruiz","location":"haul road","desc":"Rock truck backed toward grade checker; spotter stopped it.","injury":"","action":"Stand-down talk, spotter re-positioned","witnesses":"M. Lopez","createdAt":"2026-09-13T14:30:00Z","submittedAt":"2026-09-13T15:00:00Z","updatedAt":"2026-09-14T15:10:00Z","updates":[{"id":"u_first","ts":"2026-09-14T15:10:00.000Z","by":"Amber Office","byEmail":"amber@earthbasics.net","text":"Driver retrained on backing procedure. Spotter now required on the haul road."}]}]},"production_sends":{"updatedAt":"2026-08-26T19:00:00Z","data":[{"ts":"2026-08-25T18:00:00Z","date":"2026-08-25","kind":"cpy","projectCode":"26-292-03","projectName":"PROSPER RETAIL","amount":8000,"sent":true},{"ts":"2026-08-26T18:00:00Z","date":"2026-08-26","kind":"cpy","projectCode":"26-292-03","projectName":"PROSPER RETAIL","amount":8064,"sent":true},{"ts":"2026-08-26T19:00:00Z","date":"2026-08-26","kind":"cpy","projectCode":"26-292-03","projectName":"PROSPER RETAIL","amount":7500,"sent":true}]},"jha_records":{"updatedAt":"2026-08-25T17:00:00Z","data":[{"id":"jhaDEV1","projectCode":"26-292-03","projectName":"PROSPER RETAIL","date":"2026-08-25","contractor":"Earth Basics","preparedBy":"Travis Pecoy","description":"Mass ex on building pad","hazards":{"Excavating/Trenching":true},"steps":[{"step":"Excavate pad","hazard":"Open cut, traffic","control":"Slope per plan, vest + spotter"}],"signoffs":[{"name":"Server Carry One","injured":"no","sig":""},{"name":"Server Carry Two","injured":"","sig":""}],"createdAt":"2026-08-25T06:00:00Z","updatedAt":"2026-08-25T17:00:00Z"}]},"ewt_drafts":{"updatedAt":"2026-08-07T08:00:00Z","data":[{"id":"dLAPTOP1","savedAt":"2026-08-07T08:00:00Z","ticket":{"ticketNo":"21130","customer":"Laptop Draft One","jobNum":"26-292-03","description":"Written on the laptop","labor":[{"desc":"Operator","trade":"OP","reg":"8","ot":"","sb":""}],"equipment":[],"materials":[]}},{"id":"dLAPTOP2","savedAt":"2026-08-07T08:30:00Z","ticket":{"customer":"Laptop Draft Two","labor":[],"equipment":[],"materials":[]}},{"id":"dDELETEDELSEWHERE","tombstone":true,"deletedAt":"2026-08-07T08:45:00Z"}]}}}'
      } elseif ($path -like '/api/users*' -and $req.Url.Query -like '*scope=directory*') {
        $json = '{"users":[{"id":"u3","email":"ben.carter@earthbasics.net","name":"Ben Carter"},{"id":"u2","email":"maria.lopez@earthbasics.net","name":"Maria Lopez"},{"id":"dev-admin","email":"travis@earthbasics.net","name":"Travis Pecoy"}]}'
      } elseif ($path -like '/api/users*') {
        $json = '{"users":[{"id":"dev-admin","email":"travis@earthbasics.net","name":"Travis Pecoy","role":"admin","sched":["TX","CA"],"lastActiveAt":"2026-07-01T15:00:00Z","counts":{"trucking_tickets":12,"load_count":1,"ewt_records":3,"jha_records":2,"incident_reports":1}},{"id":"u2","email":"maria.lopez@earthbasics.net","name":"Maria Lopez","role":"user","sched":["CA"],"pm":["TX"],"phone":"(214) 555-0101","phoneSrc":"clue","title":"Foreman","lastActiveAt":"2026-09-21T18:19:23.557Z","counts":{"jha_records":4,"toolbox_records":2,"trucking_sends":1,"incident_reports":1}},{"id":"u3","email":"ben.carter@earthbasics.net","name":"Ben Carter","role":"user","lastActiveAt":"2026-08-12T15:00:00Z","counts":{}},{"id":"u4","email":"old.hand@earthbasics.net","name":"Old Hand","role":"disabled","counts":{"cpy_posts":3}}]}'
      }
      # Safety additions (see api/shared/safety.js): incident numbers, safety PDFs with no record, SSSPs.
      if ($path -eq '/api/project-records' -and $req.HttpMethod -ne 'POST' -and $json.StartsWith('{"jha"')) {
        $json = $json -replace '"incidents":\[\{', '"incidents":[{"number":"IR-26-004",'
        $json = $json.Substring(0, $json.Length - 1) + ',"archived":[' +
          '{"kind":"incident","date":"2026-12-02","who":"","type":"Vehicle _ Equipment","number":"","name":"Incident 2026-12-02 - Vehicle _ Equipment - b7z1.pdf","size":63625,"savedAt":"2026-12-03T01:35:20Z","pdfUrl":"/icons/logo.png"},' +
          '{"kind":"jha","date":"2026-08-20","who":"Tony Blood","type":"","number":"","name":"JHA 2026-08-20 - Tony Blood.pdf","size":210000,"savedAt":"2026-08-20T13:05:00Z","pdfUrl":"/icons/logo.png"},' +
          '{"kind":"talk","date":"2026-08-19","who":"Tony Blood","type":"","number":"","name":"Tailgate Talk 2026-08-19 - Tony Blood - x1y2.pdf","size":180000,"savedAt":"2026-08-19T12:40:00Z","pdfUrl":"/icons/logo.png"}' +
          '],"sssp":[{"name":"SSSP - Prosper Retail Rev 2.pdf","size":2400000,"savedAt":"2026-11-02T15:00:00Z","url":"/icons/logo.png"}]}'
      }
      if ($path -like '/api/records*' -and $req.Url.Query -like '*archive=1*') {
        $json = [regex]::Replace($json, '("incident_reports":\{[^\[]*\[\{)', '$1"number":"IR-26-004",')
        $json = $json -replace '^\{"ownerId":"u2","records":\{', '{"ownerId":"u2","records":{"sssp_uploads":{"updatedAt":"2026-11-02T15:00:00Z","data":[{"id":"26-292-03|SSSP - Prosper Retail Rev 2.pdf","projectCode":"26-292-03","name":"SSSP - Prosper Retail Rev 2.pdf","ts":"2026-11-02T15:00:00Z"}]},'
        $json = $json.Substring(0, $json.Length - 1) + ',"archive":{"jha":[{"name":"jha-26-292-03-2026-08-20-1755700000000.pdf","projectCode":"26-292-03","projectName":"PROSPER RETAIL","date":"2026-08-20","savedAt":"2026-08-20T13:05:00Z","size":210000}],' +
          '"talks":[],"incidents":[{"name":"incident-26-027-03-2026-12-02-1796261713000.pdf","projectCode":"26-027-03","projectName":"STREAM HYDE RANCH - PRIVATE","date":"2026-12-02","savedAt":"2026-12-03T01:35:13Z","size":63625}]}}'
      }
      $res.StatusCode = 200
      $b = [Text.Encoding]::UTF8.GetBytes($json)
      $res.ContentType = 'application/json'; $res.OutputStream.Write($b,0,$b.Length); $res.Close(); continue
    }
    $file = Join-Path $Root ($path.TrimStart('/') -replace '/','\')
    if (-not (Test-Path $file -PathType Leaf)) { $file = Join-Path $Root 'index.html' }
    $ext = [System.IO.Path]::GetExtension($file).ToLower()
    if ($mime.ContainsKey($ext)) { $res.ContentType = $mime[$ext] }
    $bytes = [System.IO.File]::ReadAllBytes($file)
    $res.ContentLength64 = $bytes.Length
    $res.OutputStream.Write($bytes, 0, $bytes.Length)
    $res.Close()
  } catch {
    try { $res.StatusCode = 500; $res.Close() } catch {}
  }
}

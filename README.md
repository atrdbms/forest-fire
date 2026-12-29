# Forest Fire Management System – Amrabad Tiger Reserve

A single-page website for exploring forest fire records of Amrabad Tiger Reserve (Telangana Forest Department).

Open `index.html` in a browser, or view it on GitHub Pages: https://atrdbms.github.io/forest-fire/

## Features
- Filters: Year, Month, Division, Range, Section, Beat, Fire occurred, Reason
- Dashboard with charts (month, year, reason, range, daily, beats, sections)
- Satellite map (Google Satellite / Hybrid / Terrain, Esri imagery) with fire points, heat map and KML / KMZ / GeoJSON upload
- ATR beat and compartment boundaries built into the map, with a 2×2 km grid coloured High / Medium / Low fire risk (score from number of fires 40%, years with fire 35%, area burnt 25%), top 10 high-risk grids and a grid-wise CSV download
- Fire occurrence table with search, sort and CSV / Excel download
- Reason-wise analysis
- Click an officer's name (records, officer ranking, charts, reports, map popups) to see that officer's fire points on a map with their fire IDs, and the list beside it
- Reports (range, section, beat, month, reason, daily register, officer-wise) with print / PDF / Excel / CSV
- FSI alerts (`#alerts`): inside the ATR-DBMS Android app, status and hours of the phone's own checks of the FSI portal, a Test alarm button and the circle's fire points between two dates. In a browser the same list comes from a Google script web app that reads the portal, at most once in 4 minutes. Its code is `apps-script/fsi-fires.gs`; paste a change into the script project "FSI fire points (Forest Fire page)" and deploy a new version of the same deployment

## Data
Data comes from the FFMIS Google Sheet (tab `FFMS-details`). The site syncs with the sheet automatically when opened and every 5 minutes (the sheet must be shared as "Anyone with the link can view"). If the sheet cannot be reached, the saved copy bundled in the page is shown.

Fire records of the TGFMIS portal (Fire Point Details, Amarabad TR, seasons from 2027) come into the sheet by themselves. Two script files bound to the sheet do it every 30 minutes: `apps-script/tgfmis-portal.gs` reads the report, takes the beat, section, range and division from latitude and longitude and the officer from the Employee Database (`tools/tgfmis_names.json` holds portal spellings the rules can't match); `apps-script/tgfmis-import.gs` adds new fires and fills in later changes. A change to these files must also be pasted into the sheet's script by hand. The sheet's tab `TGFMIS import` shows what to check.

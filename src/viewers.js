'use strict';
/** The map viewers this tool can capture. Keys are what a job lists in "maps", in page order. */
module.exports = {
  // Pittsburgh District, page 1
  cpn: {
    title: 'USACE Civil Works Map (Corps Project Notebook)',
    url: 'https://geospatial.sec.usace.army.mil/arcgis/apps/experiencebuilder/experience/?id=539d92557af94da98311fec802cbdbe4',
    kind: 'exb',
    mapWidget: 'widget_6',
    layers: [
      { title: 'Corps Projects', visible: false },
      { title: 'National Channel Framework', visible: false },
      { title: 'National Levee Database', visible: false },
      { title: 'Civil Works Land Data Migration', visible: true,
        children: { 'Land Parcel Area': true, 'Land Parcel Line': true, '*': false } }
    ]
  },
  // Pittsburgh District, page 2
  lrp: {
    title: 'USACE Pittsburgh District Local Protection Project Buffer Map',
    url: 'https://lrp.maps.arcgis.com/apps/dashboards/88c5a93c88b44fa9a6729234ff5e0c37',
    kind: 'dashboard',
    // Side panels can be dragged narrower down to these widths (px) to give the map room.
    minLeftPanel: 200,
    minRightPanel: 140
  },
  // Huntington District
  lrh408: {
    title: 'Huntington District Section 408 Public Viewer',
    url: 'https://experience.arcgis.com/experience/8c23108a0d9c4aa0bf2d430f3463c562/page/408-Viewer?views=Layers',
    kind: 'exb',
    mapWidget: 'widget_7',
    disclaimerButton: 'OK'
  }
};

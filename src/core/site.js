// Default site model: a single-building data centre. rect is the zone's box on the
// 1000 x 560 site map.
export const DEFAULT_SITE = {
  name: 'LON-2 Data Centre',
  zones: [
    { id: 'DH1', name: 'Data Hall 1', kind: 'White space', rect: { x: 20, y: 20, w: 300, h: 250 } },
    { id: 'DH2', name: 'Data Hall 2', kind: 'White space', rect: { x: 20, y: 290, w: 300, h: 250 } },
    { id: 'ERA', name: 'Electrical Room A', kind: 'PDU / switchgear', rect: { x: 340, y: 20, w: 200, h: 160 } },
    { id: 'UPS', name: 'UPS & Battery Room', kind: 'UPS / batteries', rect: { x: 340, y: 200, w: 200, h: 140 } },
    { id: 'MER', name: 'Mechanical Room', kind: 'CRAH / pumps', rect: { x: 340, y: 360, w: 200, h: 180 } },
    { id: 'CHL', name: 'Chiller Plant', kind: 'Chillers', rect: { x: 560, y: 360, w: 200, h: 180 } },
    { id: 'GEN', name: 'Generator Yard', kind: 'Standby generators', rect: { x: 560, y: 20, w: 220, h: 200 } },
    { id: 'FUEL', name: 'Fuel Farm', kind: 'Diesel storage', rect: { x: 800, y: 20, w: 180, h: 200 } },
    { id: 'ROOF', name: 'Roof Plant', kind: 'Dry coolers', rect: { x: 780, y: 360, w: 200, h: 180 } },
    { id: 'LOAD', name: 'Loading Bay', kind: 'Deliveries', rect: { x: 560, y: 240, w: 420, h: 100 } },
  ],
  adjacency: [
    ['DH1', 'DH2'], ['DH1', 'ERA'], ['DH2', 'MER'], ['ERA', 'UPS'], ['ERA', 'GEN'],
    ['UPS', 'MER'], ['MER', 'CHL'], ['CHL', 'ROOF'], ['GEN', 'FUEL'], ['GEN', 'LOAD'],
    ['FUEL', 'LOAD'], ['CHL', 'LOAD'], ['UPS', 'LOAD'],
  ],
};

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
  // Equipment sits in a zone; edges say what feeds, cools or protects what (equipment or whole zones).
  equipment: [
    { id: 'GEN-1', name: 'Standby generator 1', zoneId: 'GEN' },
    { id: 'MSB-1', name: 'Main switchboard', zoneId: 'ERA' },
    { id: 'UPS-1', name: 'UPS module 1', zoneId: 'UPS' },
    { id: 'BW-4', name: 'Busway BW-4', zoneId: 'ERA' },
    { id: 'PDU-A3', name: 'PDU A3', zoneId: 'DH1' },
    { id: 'PDU-B1', name: 'PDU B1', zoneId: 'DH2' },
    { id: 'CH-1', name: 'Chiller 1', zoneId: 'CHL' },
    { id: 'CH-2', name: 'Chiller 2', zoneId: 'CHL' },
    { id: 'CRAH-2', name: 'CRAH 2', zoneId: 'MER' },
    { id: 'PA-DH1', name: 'Pre-action valve DH1-PA2', zoneId: 'MER' },
    { id: 'PA-UPS', name: 'Clean-agent panel UPS', zoneId: 'MER' },
  ],
  edges: [
    { from: 'GEN-1', to: 'MSB-1', type: 'feeds' },
    { from: 'MSB-1', to: 'UPS-1', type: 'feeds' },
    { from: 'UPS-1', to: 'BW-4', type: 'feeds' },
    { from: 'BW-4', to: 'PDU-A3', type: 'feeds' },
    { from: 'UPS-1', to: 'PDU-B1', type: 'feeds' },
    { from: 'CH-2', to: 'CRAH-2', type: 'cools' },
    { from: 'CRAH-2', to: 'UPS', type: 'cools' },
    { from: 'CH-1', to: 'DH1', type: 'cools' },
    { from: 'PA-DH1', to: 'DH1', type: 'protects' },
    { from: 'PA-UPS', to: 'UPS', type: 'protects' },
  ],
};

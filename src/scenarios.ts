import type { FlightJSON } from "./types";

export interface ScenarioEntry {
  id: string;
  label: string;
  summary: string;
  json: FlightJSON;
}

export const SCENARIOS: ScenarioEntry[] = [
  {
    id: "rudder-reversal",
    label: "WAKE ENCOUNTER / RUDDER REVERSALS",
    summary: "Twin-jet climbing out over a coastline encounters wake turbulence. Aggressive alternating rudder pedal inputs overload the vertical stabilizer.",
    json: {
      meta: {
        title: "Wake Turbulence Encounter – Vertical Stabilizer Separation",
        aircraft: "Airbus A300-600",
        registration: "N14053",
        operator: "American Airlines",
        flight: "AAL587",
        date: "12 NOV 2001",
        startTimeUTC: "09:15:20",
        description: "Climb-out following departure. First officer applies alternating full rudder pedal inputs in response to wake turbulence, exceeding the ultimate design load of the vertical stabilizer.",
      },
      aircraftModel: "A300",
      terrain: "coastal",
      terrainElevation: 0,
      duration: 95,
      initial: { alt: 1800, ias: 240, hdg: 220, x: -1500, y: -2500, flaps: 0, gear: false, ap: false },
      script: [
        { t: 0, column: 0.1, throttle: 0.7, note: "Climbing after departure, 240 kts" },
        { t: 6, column: 0.08 },
        { t: 22, wheelOsc: { amp: 0.5, period: 3.2 }, note: "First wake turbulence encounter" },
        { t: 26, wheel: 0 },
        { t: 34, wheelOsc: { amp: 0.8, period: 3.2 }, note: "Second wake encounter" },
        { t: 36, pedalOsc: { amp: 1.0, period: 4.0 }, wheelOsc: { amp: 0.9, period: 4.0 }, note: "Alternating full rudder pedal inputs" },
        { t: 50, pedal: 0, wheel: 0, column: -0.3, throttle: 0.2 },
        { t: 56, column: 0.5, wheel: 0.6 },
      ],
    },
  },
  {
    id: "approach-stall",
    label: "LOW ENERGY APPROACH STALL",
    summary: "Autothrottle inadvertently disengaged on final approach. Airspeed decays below stall speed while the autopilot holds altitude.",
    json: {
      meta: {
        title: "Approach Stall – Autothrottle Disengaged",
        aircraft: "Boeing 737-800",
        registration: "N7370Z",
        operator: "Simulated Carrier",
        flight: "SIM1951",
        date: "25 FEB 2009",
        startTimeUTC: "10:24:10",
        description: "Aircraft on intermediate approach with flaps extended. Autothrottle retards to idle and does not advance. Autopilot trims nose-up to maintain altitude until stick shaker activation.",
      },
      aircraftModel: "B737",
      terrain: "airport",
      terrainElevation: 0,
      duration: 110,
      initial: { alt: 1900, ias: 160, hdg: 180, x: 0, y: 6000, flaps: 15, gear: true, ap: true },
      script: [
        { t: 0, note: "Established on approach, flaps 15, gear down" },
        { t: 5, flaps: 30 },
        { t: 10, at: false, throttle: 0.02, note: "Autothrottle retards to idle - not noticed" },
        { t: 20, note: "Airspeed decaying - crew occupied with checklist" },
        { t: 34, ap: false, column: 0.6, note: "Crew reacts - column pulled aft" },
        { t: 37, throttle: 1.0, column: 1.0, note: "Full aft column, TOGA thrust" },
        { t: 46, column: 0.9, wheel: -0.5 },
        { t: 52, column: 0.6, wheel: 0.7 },
        { t: 58, column: 0.9, wheel: -0.6 },
      ],
    },
  },
  {
    id: "engine-failure",
    label: "ENGINE FAILURE AFTER TAKEOFF",
    summary: "Left engine fails shortly after rotation. Insufficient rudder to counter asymmetric thrust leads to loss of directional control.",
    json: {
      meta: {
        title: "Engine Failure After Takeoff – Loss of Control",
        aircraft: "Airbus A320-200",
        registration: "F-SIM32",
        operator: "Simulated Carrier",
        flight: "SIM8501",
        date: "08 JUN 2014",
        startTimeUTC: "06:42:30",
        description: "Engine 1 suffers catastrophic failure at 600 ft AGL. Crew delays rudder application; increasing sideslip and roll cause the aircraft to depart controlled flight.",
      },
      aircraftModel: "A320",
      terrain: "plains",
      terrainElevation: 0,
      duration: 90,
      initial: { alt: 500, ias: 165, hdg: 90, pitch: 12, x: -3000, y: 0, flaps: 10, gear: false, ap: false, throttle: 0.95 },
      script: [
        { t: 0, column: 0.25, throttle: 0.95, note: "Initial climb, flaps 10" },
        { t: 10, engineFail: [0], fire: true, note: "Engine 1 catastrophic failure" },
        { t: 13, column: 0.35 },
        { t: 20, pedal: 0.25, wheel: 0.4, column: 0.45, note: "Partial rudder applied - insufficient" },
        { t: 28, pedal: 0.1, wheel: 0.2, column: 0.6 },
        { t: 36, column: 0.3, wheel: -0.4, pedal: 0, note: "Rudder released - sideslip increasing" },
        { t: 44, column: 0.9, wheel: -0.8, note: "Full aft column - aircraft stalls" },
        { t: 52, column: 0.5, wheel: 0.9 },
      ],
    },
  },
  {
    id: "cfit",
    label: "CONTROLLED FLIGHT INTO TERRAIN",
    summary: "Night descent in mountainous terrain. Wrong altitude set on the mode control panel; GPWS warning comes too late.",
    json: {
      meta: {
        title: "CFIT – Descent Below Minimum Safe Altitude",
        aircraft: "Boeing 747-400",
        registration: "N747SM",
        operator: "Simulated Cargo",
        flight: "SIM6491",
        date: "14 JAN 2012",
        startTimeUTC: "23:57:40",
        description: "Crew selects 2,000 ft on the MCP in an area with terrain rising to 4,000 ft. Aircraft descends on autopilot in darkness. GPWS 'TERRAIN, PULL UP' followed by late escape manoeuvre.",
      },
      aircraftModel: "B747",
      terrain: "mountain",
      terrainElevation: 4100,
      duration: 220,
      initial: { alt: 7500, ias: 260, hdg: 350, x: 0, y: -3000, flaps: 0, gear: false, ap: true },
      script: [
        { t: 0, note: "Cruise descent, autopilot engaged" },
        { t: 6, apVs: -2000, apIas: 260, note: "MCP altitude set to 2000 ft - V/S mode" },
        { t: 40, note: "ATC: 'descend at your discretion' - MSA not cross-checked" },
        { t: 80, note: "Crew briefing approach - terrain not displayed" },
        { t: 100, note: "GPWS alerts not acknowledged" },
      ],
    },
  },
  {
    id: "aileron-hardover",
    label: "AILERON HARDOVER / UPSET",
    summary: "Uncommanded full aileron deflection at altitude. Aircraft rolls inverted, enters a high-speed dive and exceeds structural limits.",
    json: {
      meta: {
        title: "Flight Control Hardover – In-flight Breakup",
        aircraft: "McDonnell Douglas MD-11",
        registration: "N911MD",
        operator: "Simulated Freight",
        flight: "SIM0014",
        date: "31 JUL 1997",
        startTimeUTC: "14:31:05",
        description: "Servo malfunction drives left aileron to full deflection. Crew attempts recovery but aircraft rolls through inverted and enters a steep dive, exceeding VMO by more than 30%.",
      },
      aircraftModel: "MD11",
      terrain: "ocean",
      terrainElevation: 0,
      duration: 100,
      initial: { alt: 9500, ias: 300, hdg: 45, x: 0, y: 0, flaps: 0, gear: false, ap: true },
      script: [
        { t: 0, note: "Level cruise, autopilot engaged" },
        { t: 8, ap: false, at: false, wheel: -1.0, throttle: 0.7, note: "Left aileron hardover" },
        { t: 14, column: 0.3, pedal: 0.2 },
        { t: 20, column: 0.6 },
        { t: 28, wheel: -0.7, column: 0.4 },
        { t: 34, throttle: 0.0, spoilers: 1.0, column: 0.8, note: "Speedbrakes deployed" },
      ],
    },
  },
  {
    id: "normal-landing",
    label: "NORMAL APPROACH & LANDING",
    summary: "Stabilised ILS approach with autopilot flare disconnect and manual landing. Reference case for comparison.",
    json: {
      meta: {
        title: "Stabilised Approach and Landing – Reference",
        aircraft: "Airbus A320-200",
        registration: "D-SIM20",
        operator: "Simulated Carrier",
        flight: "SIM0001",
        date: "02 MAR 2020",
        startTimeUTC: "15:02:00",
        description: "Fully configured approach with gear down and flaps full. Autopilot vertical speed mode to 60 ft, manual flare and rollout.",
      },
      aircraftModel: "A320",
      terrain: "airport",
      terrainElevation: 0,
      duration: 150,
      initial: { alt: 900, ias: 138, hdg: 0, x: 0, y: -4800, flaps: 30, gear: true, ap: true },
      script: [
        { t: 0, apVs: -640, apIas: 138, note: "Stabilised on final, gear down, flaps full" },
        { t: 30, note: "500 ft - stabilised call" },
        { t: 74, apVs: -350, apIas: 132, note: "100 ft - autopilot flare mode" },
        { t: 82, ap: false, at: false, column: 0.16, throttle: 0.32, note: "Manual approach - 50 ft" },
        { t: 90, column: 0.28, throttle: 0.20, note: "Flare - 30 ft" },
        { t: 94, column: 0.40, throttle: 0.05, note: "Touchdown flare - thrust idle" },
        { t: 101, column: 0.0, spoilers: 1.0, note: "Ground spoilers deployed - braking" },
      ],
    },
  },
];

export const TEMPLATE_SCRIPT_JSON = `{
  "meta": {
    "title": "My Reconstruction",
    "aircraft": "Boeing 737-800",
    "registration": "N123AB",
    "operator": "Example Air",
    "flight": "EXA123",
    "date": "01 JAN 2024",
    "startTimeUTC": "12:00:00",
    "description": "Describe the accident sequence here."
  },
  "aircraftModel": "B737",
  "terrain": "coastal",
  "terrainElevation": 0,
  "duration": 90,
  "initial": { "alt": 3000, "ias": 220, "hdg": 90, "flaps": 0, "gear": false, "ap": true },
  "script": [
    { "t": 0,  "note": "Level flight, autopilot on" },
    { "t": 10, "ap": false, "at": false, "column": 0.2, "wheel": 0.6, "throttle": 0.6, "note": "Manual upset" },
    { "t": 18, "wheel": -0.2, "column": -0.4 },
    { "t": 30, "column": 0.5, "throttle": 1.0, "engineFail": [1], "note": "Engine 2 failure" },
    { "t": 40, "pedalOsc": { "amp": 0.8, "period": 3 } }
  ]
}`;

export const TEMPLATE_FRAMES_JSON = `{
  "meta": {
    "title": "Imported FDR Frames",
    "aircraft": "Airbus A320-200",
    "registration": "N320FD",
    "operator": "Example Air",
    "flight": "EXA320",
    "date": "01 JAN 2024",
    "startTimeUTC": "18:44:00"
  },
  "aircraftModel": "A320",
  "terrain": "plains",
  "terrainElevation": 0,
  "frames": [
    { "t": 0,  "alt": 2500, "ias": 210, "hdg": 270, "pitch": 3,   "roll": 0,   "n1": [78, 78], "ap": true, "event": "Level at 2500 ft" },
    { "t": 10, "alt": 2500, "ias": 210, "hdg": 270, "pitch": 3,   "roll": 0,   "n1": [78, 78], "ap": true },
    { "t": 15, "alt": 2450, "ias": 215, "hdg": 275, "pitch": 1,   "roll": 15,  "n1": [78, 78], "ap": false, "wheel": 0.5, "event": "AP disconnect" },
    { "t": 25, "alt": 2100, "ias": 240, "hdg": 300, "pitch": -6,  "roll": 45,  "n1": [70, 70], "wheel": 0.8, "column": -0.2 },
    { "t": 35, "alt": 1400, "ias": 290, "hdg": 350, "pitch": -15, "roll": 80,  "n1": [60, 60], "wheel": 0.4, "column": 0.5, "event": "GPWS PULL UP", "gpws": "PULL UP" },
    { "t": 42, "alt": 600,  "ias": 330, "hdg": 20,  "pitch": -22, "roll": 60,  "n1": [90, 90], "column": 1.0, "nz": 2.1 },
    { "t": 47, "alt": 0,    "ias": 345, "hdg": 30,  "pitch": -18, "roll": 40,  "n1": [95, 95], "column": 1.0, "crashed": true, "event": "Impact" }
  ]
}`;

/* ═══════════════════════════════════════════════════════════
   RiskGuard AI — app.js
   Full dashboard logic: simulation, charts, alerts, controls
═══════════════════════════════════════════════════════════ */

'use strict';

// ─── CONFIG ─────────────────────────────────────────────────────────────────
const MAX_HISTORY = 30;         // data points kept in chart history
const UPDATE_INTERVAL_MS = 2000; // sensor update rate

const THRESHOLDS = {
  current:     { warning: 65, danger: 85 },   // Ampères
  voltage:     { warning: 240, danger: 260 },  // Volts
  temperature: { warning: 65, danger: 80 },    // °C (Celsius)
  risk:        { warning: 50, danger: 75 },    // risk score 0–100
};

// ─── STATE ───────────────────────────────────────────────────────────────────
const zones = {
  'zone-a': {
    id: 'zone-a',
    name: 'Zone A',
    label: 'Ligne d\'assemblage',
    current: 48,
    voltage: 220,
    temperature: 45,
    risk: 0,
    status: 'safe',
    offline: false,
    history: { current: [], temperature: [], labels: [] },
  },
  'zone-b': {
    id: 'zone-b',
    name: 'Zone B',
    label: 'Poste de Soudage',
    current: 72,
    voltage: 235,
    temperature: 63,
    risk: 0,
    status: 'warning',
    offline: false,
    history: { current: [], temperature: [], labels: [] },
  },
  'zone-c': {
    id: 'zone-c',
    name: 'Zone C',
    label: 'Distribution Électrique',
    current: 55,
    voltage: 228,
    temperature: 52,
    risk: 0,
    status: 'safe',
    offline: false,
    history: { current: [], temperature: [], labels: [] },
  },
};

const alerts = [];     // active alerts
const incidents = [];  // permanent history
let startTime = Date.now();
let intervalId = null;
let selectedZoneId = null;

// ─── CHART INSTANCES ─────────────────────────────────────────────────────────
let chartCurrent      = null;
let chartTemp         = null;
let chartCurrentAna   = null;
let chartTempAna      = null;
let analyticsGauges   = {};   // zone-id → canvas element reference

// ─── ZONE COLOR HELPERS ───────────────────────────────────────────────────────
const STATUS_COLORS = {
  safe:    { main: '#22c55e', dim: 'rgba(34,197,94,.6)' },
  warning: { main: '#f97316', dim: 'rgba(249,115,22,.6)' },
  danger:  { main: '#ef4444', dim: 'rgba(239,68,68,.6)' },
  offline: { main: '#64748b', dim: 'rgba(100,116,139,.4)' },
};

function getStatusColor(status) {
  return STATUS_COLORS[status] || STATUS_COLORS.safe;
}

// ─── HELPERS FRANÇAIS ────────────────────────────────────────────────────────
function statusFR(status) {
  const map = { safe: 'SÛR', warning: 'ATTENTION', danger: 'DANGER', offline: 'HORS LIGNE' };
  return map[status] || status.toUpperCase();
}

function typeLabel(type) {
  const map = { danger: 'ALERTE CRITIQUE', warning: 'AVERTISSEMENT', safe: 'SYSTÈME SÛR', info: 'INFORMATION' };
  return map[type] || type.toUpperCase();
}

// ─── AI RISK CALCULATION ──────────────────────────────────────────────────────
function calcRisk(zone) {
  if (zone.offline) return 0;

  // Weighted factors
  const currentScore = Math.min(100, ((zone.current - 30) / (THRESHOLDS.current.danger - 30)) * 100);
  const tempScore    = Math.min(100, ((zone.temperature - 30) / (THRESHOLDS.temperature.danger - 30)) * 100);

  // Variation score: compare to last reading if available
  let variation = 0;
  const hist = zone.history.current;
  if (hist.length >= 3) {
    const recent = hist.slice(-3);
    const diffs  = recent.slice(1).map((v,i) => Math.abs(v - recent[i]));
    variation    = Math.min(30, (diffs.reduce((a,b)=>a+b,0) / diffs.length) * 2);
  }

  const raw = currentScore * 0.45 + tempScore * 0.40 + variation * 0.15;
  return Math.round(Math.max(0, Math.min(100, raw)));
}

function getStatusFromRisk(risk) {
  if (risk >= THRESHOLDS.risk.danger)  return 'danger';
  if (risk >= THRESHOLDS.risk.warning) return 'warning';
  return 'safe';
}

// ─── DATA SIMULATION ──────────────────────────────────────────────────────────
function simulateSensorData() {
  Object.values(zones).forEach(zone => {
    if (zone.offline) return;

    // Small random walk
    zone.current     = clamp(zone.current     + rand(-4, 4),   10, 100);
    zone.voltage     = clamp(zone.voltage     + rand(-5, 5),  195, 265);
    zone.temperature = clamp(zone.temperature + rand(-2, 2),   20,  95);

    // Occasionally spike Zone B for realism
    if (zone.id === 'zone-b' && Math.random() < 0.08) {
      zone.current     = clamp(zone.current + rand(10, 20), 10, 100);
      zone.temperature = clamp(zone.temperature + rand(5, 12), 20, 95);
    }

    zone.risk   = calcRisk(zone);
    zone.status = getStatusFromRisk(zone.risk);

    // Record history
    const now = new Date().toLocaleTimeString('en-GB', { hour12: false });
    zone.history.current.push(zone.current);
    zone.history.temperature.push(zone.temperature);
    zone.history.labels.push(now);
    if (zone.history.current.length > MAX_HISTORY) {
      zone.history.current.shift();
      zone.history.temperature.shift();
      zone.history.labels.shift();
    }

    // Check thresholds → fire alerts
    checkThresholds(zone);
  });
}

function rand(min, max) {
  return (Math.random() * (max - min)) + min;
}
function clamp(val, min, max) {
  return Math.max(min, Math.min(max, val));
}

// ─── THRESHOLD CHECKER ────────────────────────────────────────────────────────
const cooldowns = {};  // zone-id → { current: ts, temperature: ts }

function checkThresholds(zone) {
  const now = Date.now();
  if (!cooldowns[zone.id]) cooldowns[zone.id] = {};

  // Current
  if (zone.current >= THRESHOLDS.current.danger) {
    if (!cooldowns[zone.id].current || now - cooldowns[zone.id].current > 15000) {
      cooldowns[zone.id].current = now;
      const msg = `Surintensité détectée en ${zone.name} — ${zone.current.toFixed(1)} A`;
      addAlert(msg, 'danger', zone.id);
    }
  } else if (zone.current >= THRESHOLDS.current.warning) {
    if (!cooldowns[zone.id].currentWarn || now - cooldowns[zone.id].currentWarn > 20000) {
      cooldowns[zone.id].currentWarn = now;
      const msg = `Courant élevé en ${zone.name} — ${zone.current.toFixed(1)} A`;
      addAlert(msg, 'warning', zone.id);
    }
  }

  // Temperature
  if (zone.temperature >= THRESHOLDS.temperature.danger) {
    if (!cooldowns[zone.id].temp || now - cooldowns[zone.id].temp > 15000) {
      cooldowns[zone.id].temp = now;
      const msg = `Surchauffe critique en ${zone.name} — ${zone.temperature.toFixed(1)} °C`;
      addAlert(msg, 'danger', zone.id);
    }
  } else if (zone.temperature >= THRESHOLDS.temperature.warning) {
    if (!cooldowns[zone.id].tempWarn || now - cooldowns[zone.id].tempWarn > 20000) {
      cooldowns[zone.id].tempWarn = now;
      const msg = `Température élevée en ${zone.name} — ${zone.temperature.toFixed(1)} °C`;
      addAlert(msg, 'warning', zone.id);
    }
  }
}

// ─── ALERT MANAGEMENT ────────────────────────────────────────────────────────
function addAlert(message, type, zoneId) {
  const ts = new Date().toLocaleString('en-GB');
  const alert = { id: Date.now(), message, type, zoneId, ts };
  alerts.unshift(alert);
  incidents.unshift({ ...alert });    // keep permanent copy
  if (alerts.length > 50) alerts.pop();

  renderAlerts();
  showToast(message, type);
  updateAlertBadge();
}

function clearAlerts() {
  alerts.length = 0;
  renderAlerts();
  updateAlertBadge();
}

function updateAlertBadge() {
  const count = alerts.length;
  const badge = document.getElementById('nav-badge');
  const countEl = document.getElementById('alert-count');
  const kpiVal = document.getElementById('kpi-alerts-val');

  badge.textContent = count;
  badge.classList.toggle('visible', count > 0);
  countEl.textContent = count;
  countEl.classList.toggle('show', count > 0);
  if (kpiVal) kpiVal.textContent = count;

  const kpiCard = document.getElementById('kpi-alerts-card');
  if (kpiCard) {
    kpiCard.className = 'kpi-card' + (count > 0 ? ' danger' : '');
  }
}

function renderAlerts() {
  renderAlertList('active-alerts-list', alerts);
  renderAlertList('incident-history-list', incidents);
}

function renderAlertList(containerId, list) {
  const container = document.getElementById(containerId);
  if (!container) return;
  if (list.length === 0) {
    container.innerHTML = '<div class="no-alerts">Aucune alerte enregistrée.</div>';
    return;
  }
  container.innerHTML = list.map(a => `
    <div class="alert-item ${a.type}">
      <span class="alert-icon">${a.type === 'danger' ? '🔴' : a.type === 'warning' ? '🟠' : 'ℹ️'}</span>
      <div class="alert-content">
        <div class="alert-msg">${a.message}</div>
        <div class="alert-time">${a.ts}</div>
      </div>
    </div>
  `).join('');
}

// ─── TOAST SYSTEM ────────────────────────────────────────────────────────────
function showToast(msg, type = 'info') {
  const container = document.getElementById('toast-container');
  const toast = document.createElement('div');
  toast.className = `toast ${type}`;
  const icons = { danger: '🚨', warning: '⚠️', safe: '✅', info: 'ℹ️' };
  toast.innerHTML = `
    <span class="toast-icon">${icons[type] || 'ℹ️'}</span>
    <div class="toast-body">
      <div class="toast-title">${typeLabel(type)}</div>
      <div class="toast-msg">${msg}</div>
    </div>
  `;
  container.appendChild(toast);
  setTimeout(() => {
    toast.classList.add('leaving');
    setTimeout(() => toast.remove(), 350);
  }, 5000);
}

// ─── UPTIME COUNTER ──────────────────────────────────────────────────────────
function updateUptime() {
  const elapsed = Math.floor((Date.now() - startTime) / 1000);
  const h = String(Math.floor(elapsed / 3600)).padStart(2, '0');
  const m = String(Math.floor((elapsed % 3600) / 60)).padStart(2, '0');
  const s = String(elapsed % 60).padStart(2, '0');
  const el = document.getElementById('kpi-uptime');
  if (el) el.textContent = `${h}:${m}:${s}`;
}

// ─── CLOCK ───────────────────────────────────────────────────────────────────
function updateClock() {
  const el = document.getElementById('clock');
  if (el) el.textContent = new Date().toLocaleTimeString('en-GB', { hour12: false });
}

// ─── KPI OVERALL RISK ────────────────────────────────────────────────────────
function updateOverallKPI() {
  const activeZones = Object.values(zones).filter(z => !z.offline);
  const onlineCount = activeZones.length;
  const offlineCount = Object.values(zones).length - onlineCount;

  const avgRisk = onlineCount
    ? Math.round(activeZones.reduce((a, z) => a + z.risk, 0) / onlineCount)
    : 0;
  const overallStatus = getStatusFromRisk(avgRisk);

  const el = document.getElementById('kpi-risk-val');
  if (el) el.textContent = onlineCount ? `${avgRisk}%` : 'N/A';

  const kpiCard = document.getElementById('kpi-overall');
  if (kpiCard) kpiCard.className = `kpi-card ${overallStatus}`;

  const zonesEl = document.getElementById('kpi-zones');
  if (zonesEl) zonesEl.textContent = `${onlineCount} / ${Object.keys(zones).length}`;

  // System status dot
  const dot  = document.getElementById('sys-status-dot');
  const text = document.getElementById('sys-status-text');
  if (overallStatus === 'danger') {
    dot.className = 'sys-status-dot danger';
    text.textContent = 'Alerte Critique';
  } else if (overallStatus === 'warning') {
    dot.className = 'sys-status-dot';
    text.textContent = 'Avertissement Actif';
  } else {
    dot.className = 'sys-status-dot';
    text.textContent = 'Système en Ligne';
  }
}

// ─── ZONE CARD RENDERING (DASHBOARD) ─────────────────────────────────────────
function renderZoneGrid() {
  const container = document.getElementById('zone-grid');
  if (!container) return;
  container.innerHTML = Object.values(zones).map(zone => `
    <div class="zone-card status-${zone.offline ? 'offline' : zone.status}" id="zcard-${zone.id}" onclick="openZoneModal('${zone.id}')">
      <div class="zone-card-header">
        <div class="zone-name">
          <div class="zone-dot"></div>
          ${zone.name} — <span style="font-weight:400;color:var(--text-dim)">${zone.label}</span>
        </div>
        <div class="zone-status-badge">${zone.offline ? 'HORS LIGNE' : statusFR(zone.status)}</div>
      </div>
      <div class="zone-card-metrics">
        <div class="metric">
          <span class="metric-label">Courant</span>
          <span class="metric-value" id="m-current-${zone.id}">${zone.offline ? '---' : zone.current.toFixed(1)}</span>
          <span class="metric-unit">Ampères (A)</span>
        </div>
        <div class="metric">
          <span class="metric-label">Tension</span>
          <span class="metric-value" id="m-voltage-${zone.id}">${zone.offline ? '---' : zone.voltage.toFixed(0)}</span>
          <span class="metric-unit">Volts (V)</span>
        </div>
        <div class="metric">
          <span class="metric-label">Température</span>
          <span class="metric-value" id="m-temp-${zone.id}">${zone.offline ? '---' : zone.temperature.toFixed(1)}</span>
          <span class="metric-unit">Celsius (°C)</span>
        </div>
        <div class="metric">
          <span class="metric-label">Score de Risque IA</span>
          <span class="metric-value" id="m-risk-${zone.id}" style="color:${getStatusColor(zone.offline ? 'offline' : zone.status).main}">${zone.offline ? '---' : zone.risk + '%'}</span>
          <span class="metric-unit">Score Estimé</span>
        </div>
      </div>
      <div class="zone-card-footer">
        <div class="risk-bar-wrap">
          <div class="risk-bar-label">
            <span>Niveau de Risque</span>
            <span id="rb-pct-${zone.id}">${zone.offline ? '0' : zone.risk}%</span>
          </div>
          <div class="risk-bar-track">
            <div class="risk-bar-fill" id="rb-fill-${zone.id}" style="width:${zone.offline ? 0 : zone.risk}%"></div>
          </div>
        </div>
      </div>
    </div>
  `).join('');
}

function updateZoneCards() {
  Object.values(zones).forEach(zone => {
    const card = document.getElementById(`zcard-${zone.id}`);
    if (!card) return;

    const status = zone.offline ? 'offline' : zone.status;
    card.className = `zone-card status-${status}`;

    const badge = card.querySelector('.zone-status-badge');
    if (badge) badge.textContent = zone.offline ? 'HORS LIGNE' : statusFR(zone.status);

    const setVal = (id, val, decimals = 1) => {
      const el = document.getElementById(id);
      if (el) el.textContent = zone.offline ? '---' : val.toFixed(decimals);
    };
    setVal(`m-current-${zone.id}`, zone.current);
    setVal(`m-voltage-${zone.id}`,  zone.voltage, 0);
    setVal(`m-temp-${zone.id}`,     zone.temperature);

    const riskEl = document.getElementById(`m-risk-${zone.id}`);
    if (riskEl) {
      riskEl.textContent = zone.offline ? '---' : `${zone.risk}%`;
      riskEl.style.color = getStatusColor(status).main;
    }

    const pct  = document.getElementById(`rb-pct-${zone.id}`);
    const fill = document.getElementById(`rb-fill-${zone.id}`);
    const val  = zone.offline ? 0 : zone.risk;
    if (pct)  pct.textContent = `${val}%`;
    if (fill) fill.style.width = `${val}%`;
  });
}

// ─── ZONE MODAL (DASHBOARD) ───────────────────────────────────────────────────
function openZoneModal(zoneId) {
  const zone = zones[zoneId];
  if (!zone) return;

  const status = zone.offline ? 'offline' : zone.status;
  const color  = getStatusColor(status).main;
  const body   = document.getElementById('modal-body');
  const title  = document.getElementById('modal-title');

  title.textContent = `${zone.name} — ${zone.label}`;

  body.innerHTML = `
    <div style="display:grid;grid-template-columns:1fr 1fr;gap:12px;">
      ${detailMetricHTML('⚡', 'Courant',      zone.current.toFixed(1) + ' A',   '#3b82f6')}
      ${detailMetricHTML('🔌', 'Tension',      zone.voltage.toFixed(0) + ' V',   '#a855f7')}
      ${detailMetricHTML('🌡️', 'Température',  zone.temperature.toFixed(1) + ' °C', '#f97316')}
      ${detailMetricHTML('🤖', 'Score de Risque IA', zone.risk + ' / 100',      color)}
    </div>

    <div style="background:var(--bg-card2);border:1px solid var(--border);border-radius:10px;padding:16px;margin-top:4px;">
      <div style="font-size:11px;color:var(--text-muted);text-transform:uppercase;letter-spacing:.07em;margin-bottom:8px;">
        Estimation IA des Risques
      </div>
      <div style="display:flex;align-items:center;gap:10px;">
        <div style="flex:1;">
          <div style="height:8px;background:var(--bg-input);border-radius:99px;overflow:hidden;">
            <div style="height:100%;width:${zone.risk}%;background:${color};border-radius:99px;transition:width .6s;"></div>
          </div>
        </div>
        <span style="font-family:'JetBrains Mono',monospace;font-weight:700;color:${color}">${zone.risk}%</span>
        <span style="font-size:12px;font-weight:600;color:${color};background:${color}22;padding:3px 10px;border-radius:99px;text-transform:uppercase;">${statusFR(status)}</span>
      </div>
    </div>

    <div style="font-size:12px;color:var(--text-muted);display:flex;justify-content:space-between;padding:0 2px;">
      <span>Seuils — Courant : ${THRESHOLDS.current.warning}A avert. / ${THRESHOLDS.current.danger}A danger</span>
      <span>Temp. : ${THRESHOLDS.temperature.warning}°C / ${THRESHOLDS.temperature.danger}°C</span>
    </div>
  `;

  document.getElementById('modal-backdrop').classList.add('show');
  document.getElementById('zone-modal').classList.add('show');
}

function closeModal() {
  document.getElementById('modal-backdrop').classList.remove('show');
  document.getElementById('zone-modal').classList.remove('show');
}

function detailMetricHTML(icon, label, val, color) {
  return `
    <div class="detail-metric">
      <div class="detail-metric-icon" style="background:${color}22;font-size:20px;">${icon}</div>
      <div class="detail-metric-info">
        <span class="detail-metric-label">${label}</span>
        <span class="detail-metric-val" style="color:${color}">${val}</span>
      </div>
    </div>
  `;
}

// ─── FACTORY MAP (SVG) ────────────────────────────────────────────────────────
function renderFactoryMap() {
  const container = document.getElementById('factory-map');
  if (!container) return;

  container.innerHTML = `
    <svg viewBox="0 0 800 500" xmlns="http://www.w3.org/2000/svg">
      <!-- Background grid -->
      <defs>
        <pattern id="grid" width="40" height="40" patternUnits="userSpaceOnUse">
          <path d="M 40 0 L 0 0 0 40" fill="none" stroke="#1e3050" stroke-width="0.5"/>
        </pattern>
        <filter id="glow-safe">
          <feGaussianBlur stdDeviation="4" result="blur"/>
          <feMerge><feMergeNode in="blur"/><feMergeNode in="SourceGraphic"/></feMerge>
        </filter>
      </defs>
      <rect width="800" height="500" fill="#111827"/>
      <rect width="800" height="500" fill="url(#grid)"/>

      <!-- Factory boundary -->
      <rect x="30" y="30" width="740" height="440" rx="6" fill="none" stroke="#1e3050" stroke-width="2" stroke-dasharray="8 4"/>

      <!-- ZONE A — Assembly Line (top-left) -->
      <g class="factory-zone-area" id="fz-zone-a" onclick="selectFactoryZone('zone-a')">
        <rect id="fz-rect-zone-a" x="50" y="50" width="300" height="190" rx="8" fill="rgba(22,31,46,.9)" stroke="#22c55e" stroke-width="2"/>
        <!-- Machinery icons inside -->
        <rect x="75" y="90" width="60" height="40" rx="4" fill="#1c2736" stroke="#243755" stroke-width="1"/>
        <rect x="155" y="90" width="60" height="40" rx="4" fill="#1c2736" stroke="#243755" stroke-width="1"/>
        <rect x="235" y="90" width="60" height="40" rx="4" fill="#1c2736" stroke="#243755" stroke-width="1"/>
        <!-- Conveyor belt -->
        <rect x="75" y="145" width="220" height="14" rx="7" fill="#1c2736" stroke="#243755" stroke-width="1"/>
        <circle cx="85" cy="152" r="5" fill="#243755"/>
        <circle cx="285" cy="152" r="5" fill="#243755"/>
        <line x1="85" y1="152" x2="285" y2="152" stroke="#2d3e55" stroke-width="1" stroke-dasharray="10 5"/>
        <!-- Label -->
        <text class="zone-label-text" x="200" y="195" text-anchor="middle">ZONE A</text>
        <text class="zone-sub-text" x="200" y="212" text-anchor="middle">Ligne d'assemblage</text>
        <!-- Status indicator -->
        <circle id="fmap-dot-zone-a" cx="305" cy="70" r="8" fill="#22c55e" opacity="0.9"/>
      </g>

      <!-- ZONE B — Welding Station (top-right) -->
      <g class="factory-zone-area" id="fz-zone-b" onclick="selectFactoryZone('zone-b')">
        <rect id="fz-rect-zone-b" x="380" y="50" width="380" height="190" rx="8" fill="rgba(22,31,46,.9)" stroke="#f97316" stroke-width="2"/>
        <!-- Welding arm icons -->
        <circle cx="430" cy="130" r="22" fill="#1c2736" stroke="#243755" stroke-width="1"/>
        <line x1="430" y1="108" x2="430" y2="90" stroke="#243755" stroke-width="3" stroke-linecap="round"/>
        <circle cx="510" cy="130" r="22" fill="#1c2736" stroke="#243755" stroke-width="1"/>
        <line x1="510" y1="108" x2="510" y2="90" stroke="#243755" stroke-width="3" stroke-linecap="round"/>
        <!-- Electrical panel -->
        <rect cx="600" cy="110" x="570" y="80" width="55" height="80" rx="4" fill="#1c2736" stroke="#243755" stroke-width="1"/>
        <rect x="578" y="90" width="16" height="10" rx="2" fill="#243755"/>
        <rect x="602" y="90" width="16" height="10" rx="2" fill="#243755"/>
        <rect x="578" y="108" width="16" height="10" rx="2" fill="#243755"/>
        <rect x="602" y="108" width="16" height="10" rx="2" fill="#243755"/>
        <circle cx="597" cy="138" r="7" fill="#2d3e55"/>
        <!-- Label -->
        <text class="zone-label-text" x="570" y="195" text-anchor="middle">ZONE B</text>
        <text class="zone-sub-text" x="570" y="212" text-anchor="middle">Poste de Soudage</text>
        <!-- Status indicator -->
        <circle id="fmap-dot-zone-b" cx="735" cy="70" r="8" fill="#f97316" opacity="0.9"/>
      </g>

      <!-- ZONE C — Power Distribution (bottom) -->
      <g class="factory-zone-area" id="fz-zone-c" onclick="selectFactoryZone('zone-c')">
        <rect id="fz-rect-zone-c" x="50" y="270" width="710" height="185" rx="8" fill="rgba(22,31,46,.9)" stroke="#22c55e" stroke-width="2"/>
        <!-- Power distribution panel -->
        <rect x="80" y="300" width="120" height="130" rx="4" fill="#1c2736" stroke="#243755" stroke-width="1"/>
        <rect x="90" y="310" width="30" height="50" rx="2" fill="#243755"/>
        <rect x="130" y="310" width="30" height="50" rx="2" fill="#243755"/>
        <rect x="170" y="310" width="15" height="50" rx="2" fill="#2d3e55"/>
        <text style="font-family:'JetBrains Mono',monospace;font-size:9px;fill:#64748b;" x="140" y="385" text-anchor="middle">DIST. ALIM.</text>
        <!-- Transformer symbols -->
        <circle cx="290" cy="340" r="28" fill="#1c2736" stroke="#243755" stroke-width="1"/>
        <circle cx="290" cy="340" r="16" fill="#243755"/>
        <circle cx="350" cy="340" r="28" fill="#1c2736" stroke="#243755" stroke-width="1"/>
        <circle cx="350" cy="340" r="16" fill="#243755"/>
        <text style="font-family:'JetBrains Mono',monospace;font-size:8px;fill:#64748b;" x="320" y="395" text-anchor="middle">TRANSFORMATEURS</text>
        <!-- Cable runs -->
        <path d="M200 340 Q250 340 265 340" fill="none" stroke="#2d3e55" stroke-width="4"/>
        <path d="M370 340 Q450 340 450 350" fill="none" stroke="#2d3e55" stroke-width="4"/>
        <!-- Meter boxes -->
        <rect x="450" y="295" width="70" height="90" rx="4" fill="#1c2736" stroke="#243755" stroke-width="1"/>
        <circle cx="485" cy="340" r="25" fill="none" stroke="#2d3e55" stroke-width="2"/>
        <line x1="485" y1="340" x2="485" y2="320" stroke="#3b82f6" stroke-width="2" stroke-linecap="round"/>
        <text style="font-family:'JetBrains Mono',monospace;font-size:8px;fill:#64748b;" x="485" y="400" text-anchor="middle">COMPTEUR</text>
        <!-- Busbars -->
        <rect x="540" y="310" width="200" height="8" rx="2" fill="#243755"/>
        <rect x="540" y="330" width="200" height="8" rx="2" fill="#243755"/>
        <rect x="540" y="350" width="200" height="8" rx="2" fill="#243755"/>
        <line x1="580" y1="318" x2="580" y2="310" stroke="#3b82f6" stroke-width="2"/>
        <line x1="640" y1="318" x2="640" y2="310" stroke="#3b82f6" stroke-width="2"/>
        <line x1="700" y1="318" x2="700" y2="310" stroke="#3b82f6" stroke-width="2"/>
        <!-- Label -->
        <text class="zone-label-text" x="400" y="430" text-anchor="middle">ZONE C</text>
        <text class="zone-sub-text" x="400" y="447" text-anchor="middle">Distribution Électrique</text>
        <!-- Status indicator -->
        <circle id="fmap-dot-zone-c" cx="725" cy="290" r="8" fill="#22c55e" opacity="0.9"/>
      </g>

      <!-- Legend -->
      <g transform="translate(30, 480)">
        <circle cx="8" cy="0" r="5" fill="#22c55e"/>
        <text style="font-size:10px;fill:#64748b;" x="18" y="4">Sûr</text>
        <circle cx="65" cy="0" r="5" fill="#f97316"/>
        <text style="font-size:10px;fill:#64748b;" x="75" y="4">Attention</text>
        <circle cx="155" cy="0" r="5" fill="#ef4444"/>
        <text style="font-size:10px;fill:#64748b;" x="165" y="4">Danger</text>
        <circle cx="225" cy="0" r="5" fill="#64748b"/>
        <text style="font-size:10px;fill:#64748b;" x="235" y="4">Hors ligne</text>
      </g>
    </svg>
  `;
}

function updateFactoryMapColors() {
  Object.values(zones).forEach(zone => {
    const status = zone.offline ? 'offline' : zone.status;
    const color  = getStatusColor(status).main;

    const rect = document.getElementById(`fz-rect-${zone.id}`);
    const dot  = document.getElementById(`fmap-dot-${zone.id}`);
    if (rect) {
      rect.setAttribute('stroke', color);
      rect.setAttribute('fill', `${color}0d`);
    }
    if (dot) dot.setAttribute('fill', color);
  });
}

function selectFactoryZone(zoneId) {
  selectedZoneId = zoneId;
  const zone = zones[zoneId];
  if (!zone) return;

  const status = zone.offline ? 'offline' : zone.status;
  const color  = getStatusColor(status).main;

  const title = document.getElementById('zone-detail-title');
  const body  = document.getElementById('zone-detail-body');
  if (title) title.textContent = `${zone.name} — ${zone.label}`;
  if (body) {
    body.innerHTML = `
      <div class="detail-metric">
        <div class="detail-metric-icon" style="background:#3b82f622;font-size:18px;">⚡</div>
        <div class="detail-metric-info">
          <span class="detail-metric-label">Courant</span>
          <span class="detail-metric-val" style="color:#3b82f6">${zone.offline ? '---' : zone.current.toFixed(1) + ' A'}</span>
        </div>
      </div>
      <div class="detail-metric">
        <div class="detail-metric-icon" style="background:#a855f722;font-size:18px;">🔌</div>
        <div class="detail-metric-info">
          <span class="detail-metric-label">Tension</span>
          <span class="detail-metric-val" style="color:#a855f7">${zone.offline ? '---' : zone.voltage.toFixed(0) + ' V'}</span>
        </div>
      </div>
      <div class="detail-metric">
        <div class="detail-metric-icon" style="background:#f9731622;font-size:18px;">🌡️</div>
        <div class="detail-metric-info">
          <span class="detail-metric-label">Température</span>
          <span class="detail-metric-val" style="color:#f97316">${zone.offline ? '---' : zone.temperature.toFixed(1) + ' °C'}</span>
        </div>
      </div>
      <div class="detail-metric">
        <div class="detail-metric-icon" style="background:${color}22;font-size:18px;">🤖</div>
        <div class="detail-metric-info">
          <span class="detail-metric-label">Score de Risque IA</span>
          <span class="detail-metric-val" style="color:${color}">${zone.offline ? '---' : zone.risk + ' / 100'}</span>
        </div>
      </div>
      <div style="background:var(--bg-card2);border:1px solid var(--border);border-radius:10px;padding:14px;">
        <div style="font-size:10px;color:var(--text-muted);text-transform:uppercase;margin-bottom:6px;">Statut</div>
        <div style="font-weight:700;font-size:16px;color:${color};text-transform:uppercase;">${statusFR(status)}</div>
      </div>
    `;
  }
}

function updateFactoryDetailPanel() {
  if (selectedZoneId) selectFactoryZone(selectedZoneId);
}

function closeZoneDetail() {
  selectedZoneId = null;
  const body  = document.getElementById('zone-detail-body');
  const title = document.getElementById('zone-detail-title');
  if (title) title.textContent = 'Sélectionner une Zone';
  if (body)  body.innerHTML = '<p style="color:var(--text-muted); text-align:center; padding:2rem 0;">Cliquez sur une zone du plan pour afficher ses détails</p>';
}

// ─── ANALYTICS CARDS ─────────────────────────────────────────────────────────
function renderAnalyticsGrid() {
  const container = document.getElementById('analytics-grid');
  if (!container) return;

  container.innerHTML = Object.values(zones).map(zone => {
    const status = zone.offline ? 'offline' : zone.status;
    const color  = getStatusColor(status).main;
    return `
      <div class="analytics-card" id="ana-card-${zone.id}">
        <div class="analytics-card-header">
          <div class="analytics-zone-name" style="display:flex;align-items:center;gap:8px;">
            <div style="width:8px;height:8px;border-radius:50%;background:${color};"></div>
            ${zone.name}
          </div>
          <div class="zone-status-badge status-${status}" style="font-size:10px;padding:3px 10px;border-radius:99px;font-weight:700;background:${color}22;color:${color}">
            ${status.toUpperCase()}
          </div>
        </div>

        <div class="risk-gauge-wrap">
          <div style="position:relative;display:flex;align-items:center;justify-content:center;padding:10px 0;">
            <svg viewBox="0 0 120 70" width="140" height="84">
              <path d="M10 65 A 55 55 0 0 1 110 65" fill="none" stroke="#1e3050" stroke-width="10" stroke-linecap="round"/>
              <path id="gauge-arc-${zone.id}" d="M10 65 A 55 55 0 0 1 110 65" fill="none" stroke="${color}" stroke-width="10" stroke-linecap="round"
                    stroke-dasharray="173" stroke-dashoffset="${173 - (zone.offline ? 0 : zone.risk / 100 * 173)}"/>
              <text x="60" y="62" text-anchor="middle" font-family="JetBrains Mono" font-size="24" font-weight="700" fill="${color}" id="gauge-txt-${zone.id}">
                ${zone.offline ? '--' : zone.risk}
              </text>
            </svg>
          </div>
          <div class="risk-ai-label">🤖 Estimation IA des Risques</div>
        </div>

        <div class="analytics-metrics">
          <div class="analytics-metric">
            <div class="lbl">Courant</div>
            <div class="val" id="ana-cur-${zone.id}">${zone.offline ? '--' : zone.current.toFixed(1)} A</div>
          </div>
          <div class="analytics-metric">
            <div class="lbl">Tension</div>
            <div class="val" id="ana-vol-${zone.id}">${zone.offline ? '--' : zone.voltage.toFixed(0)} V</div>
          </div>
          <div class="analytics-metric">
            <div class="lbl">Température</div>
            <div class="val" id="ana-tmp-${zone.id}">${zone.offline ? '--' : zone.temperature.toFixed(1)} °C</div>
          </div>
          <div class="analytics-metric">
            <div class="lbl">Indice Z</div>
            <div class="val" id="ana-zsc-${zone.id}" style="color:${color};">${zone.offline ? '--' : zone.risk >= 75 ? '⬆ Élevé' : zone.risk >= 50 ? '→ Moyen' : '⬇ Faible'}</div>
          </div>
        </div>
      </div>
    `;
  }).join('');
}

function updateAnalyticsCards() {
  Object.values(zones).forEach(zone => {
    const status = zone.offline ? 'offline' : zone.status;
    const color  = getStatusColor(status).main;

    const setText = (id, text) => {
      const el = document.getElementById(id);
      if (el) el.textContent = text;
    };

    setText(`ana-cur-${zone.id}`, zone.offline ? '--' : `${zone.current.toFixed(1)} A`);
    setText(`ana-vol-${zone.id}`, zone.offline ? '--' : `${zone.voltage.toFixed(0)} V`);
    setText(`ana-tmp-${zone.id}`, zone.offline ? '--' : `${zone.temperature.toFixed(1)} °C`);

    const zscEl = document.getElementById(`ana-zsc-${zone.id}`);
    if (zscEl) {
      zscEl.textContent = zone.offline ? '--' : zone.risk >= 75 ? '⬆ Élevé' : zone.risk >= 50 ? '→ Moyen' : '⬇ Faible';
      zscEl.style.color = color;
    }

    // Update SVG gauge arc
    const arc = document.getElementById(`gauge-arc-${zone.id}`);
    const txt = document.getElementById(`gauge-txt-${zone.id}`);
    const pct = zone.offline ? 0 : zone.risk;
    if (arc) {
      arc.setAttribute('stroke', color);
      arc.setAttribute('stroke-dashoffset', String(173 - pct / 100 * 173));
    }
    if (txt) {
      txt.textContent = zone.offline ? '--' : String(zone.risk);
      txt.setAttribute('fill', color);
    }

    // Update badge in header
    const card = document.getElementById(`ana-card-${zone.id}`);
    if (card) {
      const badge = card.querySelector('.zone-status-badge');
      const dot   = card.querySelector('[style*="border-radius:50%"]');
      if (badge) {
        badge.textContent = status.toUpperCase();
        badge.style.background = `${color}22`;
        badge.style.color = color;
      }
      if (dot) dot.style.background = color;
    }
  });
}

// ─── CONTROLS ─────────────────────────────────────────────────────────────────
function renderControlsGrid() {
  const container = document.getElementById('controls-grid');
  if (!container) return;

  container.innerHTML = Object.values(zones).map(zone => {
    const status = zone.offline ? 'offline' : zone.status;
    const color  = getStatusColor(status).main;
    return `
      <div class="control-card" id="ctrl-card-${zone.id}">
        <div class="control-card-header">
          <div class="control-zone-name">
            <div style="width:10px;height:10px;border-radius:50%;background:${color};"></div>
            ${zone.name}
            <span style="font-size:12px;font-weight:400;color:var(--text-muted)">${zone.label}</span>
          </div>
          <div style="font-size:11px;font-weight:700;color:${color};background:${color}22;padding:3px 10px;border-radius:99px;text-transform:uppercase;">${status}</div>
        </div>

        <div class="control-metrics">
          <div class="control-metric">
            <div class="lbl">Courant</div>
            <div class="val" id="ctrl-cur-${zone.id}">${zone.offline ? '---' : zone.current.toFixed(1)} A</div>
          </div>
          <div class="control-metric">
            <div class="lbl">Tension</div>
            <div class="val" id="ctrl-vol-${zone.id}">${zone.offline ? '---' : zone.voltage.toFixed(0)} V</div>
          </div>
          <div class="control-metric">
            <div class="lbl">Temp.</div>
            <div class="val" id="ctrl-tmp-${zone.id}">${zone.offline ? '---' : zone.temperature.toFixed(1)} °C</div>
          </div>
        </div>

        <div class="control-actions">
          <button class="btn-cutpower" id="btn-cut-${zone.id}" onclick="cutPower('${zone.id}')" ${zone.offline ? 'disabled' : ''}>
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><line x1="18.36" y1="6.64" x2="6.34" y2="18.66"/><circle cx="12" cy="12" r="10"/></svg>
            Couper l'Alimentation
          </button>
          <button class="btn-restore" id="btn-rst-${zone.id}" onclick="restorePower('${zone.id}')" ${zone.offline ? '' : 'disabled'}>
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M23 12a11 11 0 1 1-4.51-8.94"/><polyline points="23 3 23 9 17 9"/></svg>
            Rétablir
          </button>
        </div>
      </div>
    `;
  }).join('');
}

function cutPower(zoneId) {
  const zone = zones[zoneId];
  if (!zone || zone.offline) return;

  zone.offline = true;
  zone.status  = 'safe';
  zone.risk    = 0;

  const msg = `Alimentation coupée manuellement en ${zone.name} par l'opérateur`;
  addAlert(msg, 'info', zoneId);
  showToast(`Alimentation de ${zone.name} déconnectée`, 'info');

  updateAllUI();
}

function restorePower(zoneId) {
  const zone = zones[zoneId];
  if (!zone || !zone.offline) return;

  zone.offline = false;

  const msg = `Alimentation rétablie en ${zone.name}`;
  addAlert(msg, 'safe', zoneId);
  showToast(`Alimentation de ${zone.name} rétablie`, 'safe');

  updateAllUI();
}

function updateControlCards() {
  Object.values(zones).forEach(zone => {
    const status = zone.offline ? 'offline' : zone.status;
    const color  = getStatusColor(status).main;

    const card = document.getElementById(`ctrl-card-${zone.id}`);
    if (!card) return;

    const badge = card.querySelector('[style*="border-radius:99px"]');
    const dot   = card.querySelector('[style*="border-radius:50%"]');
    if (badge) { badge.textContent = status.toUpperCase(); badge.style.color = color; badge.style.background = `${color}22`; }
    if (dot)   dot.style.background = color;

    const setText = (id, val) => {
      const el = document.getElementById(id);
      if (el) el.textContent = val;
    };
    setText(`ctrl-cur-${zone.id}`, zone.offline ? '---' : `${zone.current.toFixed(1)} A`);
    setText(`ctrl-vol-${zone.id}`, zone.offline ? '---' : `${zone.voltage.toFixed(0)} V`);
    setText(`ctrl-tmp-${zone.id}`, zone.offline ? '---' : `${zone.temperature.toFixed(1)} °C`);

    const cutBtn = document.getElementById(`btn-cut-${zone.id}`);
    const rstBtn = document.getElementById(`btn-rst-${zone.id}`);
    if (cutBtn) cutBtn.disabled = zone.offline;
    if (rstBtn) rstBtn.disabled = !zone.offline;
  });
}

// ─── CHARTS ──────────────────────────────────────────────────────────────────
const ZONE_COLORS = {
  'zone-a': '#3b82f6',
  'zone-b': '#f97316',
  'zone-c': '#a855f7',
};

const CHART_DEFAULTS = {
  responsive: true,
  maintainAspectRatio: false,
  animation: { duration: 500 },
  plugins: {
    legend: {
      labels: { color: '#94a3b8', font: { family: 'Inter', size: 11 }, boxWidth: 12, boxHeight: 12 }
    },
    tooltip: {
      backgroundColor: '#161f2e',
      borderColor: '#1e3050',
      borderWidth: 1,
      titleColor: '#e2e8f0',
      bodyColor: '#94a3b8',
    }
  },
  scales: {
    x: {
      ticks: { color: '#64748b', font: { family: 'JetBrains Mono', size: 9 }, maxRotation: 0, maxTicksLimit: 8 },
      grid:  { color: '#1e3050' }
    },
    y: {
      ticks: { color: '#64748b', font: { family: 'JetBrains Mono', size: 9 } },
      grid:  { color: '#1e3050' }
    }
  }
};

function makeDataset(zone, field) {
  const color = ZONE_COLORS[zone.id];
  return {
    label: zone.name,
    data: [...zone.history[field]],
    borderColor: color,
    backgroundColor: color + '18',
    borderWidth: 2,
    pointRadius: 0,
    tension: 0.4,
    fill: true,
  };
}

function initCharts() {
  const labels = zones['zone-a'].history.labels;

  // Dashboard - Current
  const ctxC = document.getElementById('chart-current');
  if (ctxC) {
    chartCurrent = new Chart(ctxC, {
      type: 'line',
      data: { labels: [...labels], datasets: Object.values(zones).map(z => makeDataset(z, 'current')) },
      options: { ...CHART_DEFAULTS, plugins: { ...CHART_DEFAULTS.plugins }, scales: { ...CHART_DEFAULTS.scales, y: { ...CHART_DEFAULTS.scales.y, min: 0, max: 110, title: { display: true, text: 'A', color: '#64748b' } } } }
    });
  }

  // Dashboard - Temperature
  const ctxT = document.getElementById('chart-temp');
  if (ctxT) {
    chartTemp = new Chart(ctxT, {
      type: 'line',
      data: { labels: [...labels], datasets: Object.values(zones).map(z => makeDataset(z, 'temperature')) },
      options: { ...CHART_DEFAULTS, scales: { ...CHART_DEFAULTS.scales, y: { ...CHART_DEFAULTS.scales.y, min: 0, max: 100, title: { display: true, text: '°C', color: '#64748b' } } } }
    });
  }

  // Analytics - Current
  const ctxCA = document.getElementById('chart-current-analytics');
  if (ctxCA) {
    chartCurrentAna = new Chart(ctxCA, {
      type: 'line',
      data: { labels: [...labels], datasets: Object.values(zones).map(z => makeDataset(z, 'current')) },
      options: { ...CHART_DEFAULTS, scales: { ...CHART_DEFAULTS.scales, y: { ...CHART_DEFAULTS.scales.y, min: 0, max: 110 } } }
    });
  }

  // Analytics - Temperature
  const ctxTA = document.getElementById('chart-temp-analytics');
  if (ctxTA) {
    chartTempAna = new Chart(ctxTA, {
      type: 'line',
      data: { labels: [...labels], datasets: Object.values(zones).map(z => makeDataset(z, 'temperature')) },
      options: { ...CHART_DEFAULTS, scales: { ...CHART_DEFAULTS.scales, y: { ...CHART_DEFAULTS.scales.y, min: 0, max: 100 } } }
    });
  }
}

function updateCharts() {
  const labels = zones['zone-a'].history.labels;

  [chartCurrent, chartCurrentAna].forEach(chart => {
    if (!chart) return;
    chart.data.labels = [...labels];
    chart.data.datasets.forEach((ds, i) => {
      const zone = Object.values(zones)[i];
      ds.data = zone.offline ? Array(labels.length).fill(null) : [...zone.history.current];
    });
    chart.update('none');
  });

  [chartTemp, chartTempAna].forEach(chart => {
    if (!chart) return;
    chart.data.labels = [...labels];
    chart.data.datasets.forEach((ds, i) => {
      const zone = Object.values(zones)[i];
      ds.data = zone.offline ? Array(labels.length).fill(null) : [...zone.history.temperature];
    });
    chart.update('none');
  });
}

// ─── SECTION NAVIGATION ───────────────────────────────────────────────────────
const SECTION_TITLES = {
  dashboard: 'Vue d\'Ensemble',
  factory:   'Plan d\'Usine',
  analytics: 'Analytique des Risques',
  alerts:    'Journal des Alertes & Incidents',
  controls:  'Commandes d\'Alimentation',
};

function switchSection(name, navEl) {
  // Hide all sections
  document.querySelectorAll('.section').forEach(s => s.classList.remove('active'));
  document.querySelectorAll('.nav-item').forEach(n => n.classList.remove('active'));

  // Show target section
  const target = document.getElementById(`section-${name}`);
  if (target) target.classList.add('active');
  if (navEl)  navEl.classList.add('active');

  // Update page title
  const title = document.getElementById('page-title');
  if (title) title.textContent = SECTION_TITLES[name] || name;

  // Re-render factory map when navigating to it
  if (name === 'factory') {
    renderFactoryMap();
    updateFactoryMapColors();
  }
}

// ─── SIDEBAR TOGGLE ───────────────────────────────────────────────────────────
function toggleSidebar() {
  document.getElementById('sidebar').classList.toggle('open');
}

// ─── MASTER UPDATE ───────────────────────────────────────────────────────────
function updateAllUI() {
  updateZoneCards();
  updateAnalyticsCards();
  updateControlCards();
  updateFactoryMapColors();
  updateFactoryDetailPanel();
  updateCharts();
  updateOverallKPI();
  updateAlertBadge();
}

// ─── MAIN LOOP ────────────────────────────────────────────────────────────────
function tick() {
  simulateSensorData();
  updateAllUI();
  updateUptime();
}

// ─── SEED INITIAL HISTORY ────────────────────────────────────────────────────
function seedHistory() {
  for (let i = 0; i < MAX_HISTORY; i++) {
    Object.values(zones).forEach(zone => {
      zone.history.current.push(zone.current + rand(-8, 8));
      zone.history.temperature.push(zone.temperature + rand(-4, 4));
      const t = new Date(Date.now() - (MAX_HISTORY - i) * UPDATE_INTERVAL_MS);
      zone.history.labels.push(t.toLocaleTimeString('en-GB', { hour12: false }));
    });
  }
  Object.values(zones).forEach(zone => {
    zone.risk   = calcRisk(zone);
    zone.status = getStatusFromRisk(zone.risk);
  });
}

// ─── BOOT ────────────────────────────────────────────────────────────────────
document.addEventListener('DOMContentLoaded', () => {
  seedHistory();
  renderZoneGrid();
  renderAnalyticsGrid();
  renderControlsGrid();
  renderFactoryMap();
  initCharts();
  updateAllUI();

  // Initial simulated alert for Zone B (already in warning)
  addAlert('Courant élevé détecté en Zone B — Poste de Soudage. Surveillance recommandée.', 'warning', 'zone-b');

  // Start real-time loop
  intervalId = setInterval(tick, UPDATE_INTERVAL_MS);

  // Uptime & clock every second
  setInterval(() => { updateUptime(); updateClock(); }, 1000);
  updateClock();
});

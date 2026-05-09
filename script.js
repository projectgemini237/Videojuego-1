/**
 * ============================================================
 *  COLONY SIMULATOR  —  Core Engine
 *  Arquitectura: Perlin Noise · Map · Camera · Game Loop
 * ============================================================
 */

'use strict';

/* ─────────────────────────────────────────────────────────────
   1. UTILIDADES GENERALES
───────────────────────────────────────────────────────────── */

/**
 * Interpolación suave (smoothstep cúbico de Perlin).
 * Curva: 6t⁵ − 15t⁴ + 10t³
 */
function fade(t) {
  return t * t * t * (t * (t * 6 - 15) + 10);
}

/** Interpolación lineal */
function lerp(a, b, t) {
  return a + t * (b - a);
}

/** Gradiente dot-product 2D basado en hash de permutación */
function grad(hash, x, y) {
  const h = hash & 3;
  const u = h < 2 ? x : y;
  const v = h < 2 ? y : x;
  return ((h & 1) ? -u : u) + ((h & 2) ? -v : v);
}

/* ─────────────────────────────────────────────────────────────
   2. PERLIN NOISE  (implementación desde cero, sin librerías)
───────────────────────────────────────────────────────────── */

class PerlinNoise {
  /**
   * @param {number} seed - Semilla entera para reproducibilidad
   */
  constructor(seed = 0) {
    this.seed = seed;
    this.perm = new Uint8Array(512);
    this._buildPermutation(seed);
  }

  /** Genera la tabla de permutación aleatoria (Fisher-Yates con semilla) */
  _buildPermutation(seed) {
    const p = new Uint8Array(256);
    for (let i = 0; i < 256; i++) p[i] = i;

    // PRNG determinista (LCG) para reproducibilidad
    let s = seed >>> 0;
    const rand = () => {
      s = (Math.imul(1664525, s) + 1013904223) >>> 0;
      return s / 0xFFFFFFFF;
    };

    // Fisher-Yates shuffle
    for (let i = 255; i > 0; i--) {
      const j = Math.floor(rand() * (i + 1));
      [p[i], p[j]] = [p[j], p[i]];
    }

    // Duplicar para evitar desbordamiento de índice
    for (let i = 0; i < 512; i++) {
      this.perm[i] = p[i & 255];
    }
  }

  /**
   * Ruido de Perlin 2D.
   * @returns {number} Valor en rango aproximado [-1, 1]
   */
  noise2D(x, y) {
    // Celda entera
    const X = Math.floor(x) & 255;
    const Y = Math.floor(y) & 255;

    // Posición relativa dentro de la celda [0,1)
    const xf = x - Math.floor(x);
    const yf = y - Math.floor(y);

    // Curvas de suavizado
    const u = fade(xf);
    const v = fade(yf);

    // Hashes de las 4 esquinas
    const aa = this.perm[this.perm[X]     + Y];
    const ab = this.perm[this.perm[X]     + Y + 1];
    const ba = this.perm[this.perm[X + 1] + Y];
    const bb = this.perm[this.perm[X + 1] + Y + 1];

    // Interpolación bilineal de los cuatro gradientes
    return lerp(
      lerp(grad(aa, xf,     yf    ), grad(ba, xf - 1, yf    ), u),
      lerp(grad(ab, xf,     yf - 1), grad(bb, xf - 1, yf - 1), u),
      v
    );
  }

  /**
   * Ruido fractal (octavas de Perlin / fBm).
   * Combina múltiples capas para mayor detalle y naturalismo.
   *
   * @param {number} x
   * @param {number} y
   * @param {number} octaves     - Número de capas (más = más detalle)
   * @param {number} persistence - Amplitud por octava (0–1)
   * @param {number} lacunarity  - Escala de frecuencia entre octavas
   * @returns {number} Valor normalizado en [0, 1]
   */
  fbm(x, y, octaves = 6, persistence = 0.5, lacunarity = 2.0) {
    let value     = 0;
    let amplitude = 1;
    let frequency = 1;
    let maxValue  = 0;

    for (let i = 0; i < octaves; i++) {
      value    += this.noise2D(x * frequency, y * frequency) * amplitude;
      maxValue += amplitude;
      amplitude *= persistence;
      frequency *= lacunarity;
    }

    // Normalizar a [0, 1]
    return (value / maxValue + 1) / 2;
  }
}

/* ─────────────────────────────────────────────────────────────
   3. DEFINICIÓN DE BIOMAS
───────────────────────────────────────────────────────────── */

const BIOME = Object.freeze({
  DEEP_WATER:    { id: 0, name: 'Agua Profunda',    color: '#1a3a5c', threshold: 0.35 },
  SHALLOW_WATER: { id: 1, name: 'Agua Poco Profunda',color: '#2e6da4', threshold: 0.45 },
  SAND:          { id: 2, name: 'Arena / Costa',     color: '#c8b560', threshold: 0.55 },
  GRASS:         { id: 3, name: 'Tierra / Pasto',    color: '#3d7a3d', threshold: 0.75 },
  MOUNTAIN:      { id: 4, name: 'Montaña / Roca',    color: '#7a7a7a', threshold: Infinity },
});

/** Colores de borde/sombra sutiles para dar profundidad */
const BIOME_SHADE = {
  0: '#0d2238',
  1: '#1e5080',
  2: '#a89540',
  3: '#2d5c2d',
  4: '#5a5a5a',
};

/**
 * Determina el bioma a partir del valor de elevación (0–1).
 * @param {number} elevation
 * @returns {object} Objeto BIOME
 */
function getBiome(elevation) {
  if (elevation < BIOME.DEEP_WATER.threshold)    return BIOME.DEEP_WATER;
  if (elevation < BIOME.SHALLOW_WATER.threshold) return BIOME.SHALLOW_WATER;
  if (elevation < BIOME.SAND.threshold)          return BIOME.SAND;
  if (elevation < BIOME.GRASS.threshold)         return BIOME.GRASS;
  return BIOME.MOUNTAIN;
}

/* ─────────────────────────────────────────────────────────────
   4. CLASE MAP
───────────────────────────────────────────────────────────── */

class GameMap {
  /**
   * @param {object} options
   * @param {number} options.cols      - Número de columnas de tiles
   * @param {number} options.rows      - Número de filas de tiles
   * @param {number} options.tileSize  - Tamaño en px de cada tile (lógico)
   * @param {number} options.seed      - Semilla de generación
   * @param {number} options.scale     - Escala de muestreo del ruido (menor = más zoom)
   */
  constructor({
    cols     = 128,
    rows     = 128,
    tileSize = 32,
    seed     = Date.now(),
    scale    = 0.004,
  } = {}) {
    this.cols     = cols;
    this.rows     = rows;
    this.tileSize = tileSize;
    this.seed     = seed;
    this.scale    = scale;

    this.widthPx  = cols * tileSize;   // ancho total del mapa en px
    this.heightPx = rows * tileSize;   // alto total del mapa en px

    this.noise = new PerlinNoise(seed);

    /** @type {Array<Array<{biome: object, elevation: number}>>} */
    this.grid = [];

    this._generate();
  }

  /** Construye la cuadrícula aplicando ruido fBm a cada celda */
  _generate() {
    this.grid = [];
    for (let row = 0; row < this.rows; row++) {
      const rowArr = [];
      for (let col = 0; col < this.cols; col++) {
        const elevation = this.noise.fbm(
          col * this.scale * this.cols,
          row * this.scale * this.rows,
          6,    // octaves
          0.5,  // persistence
          2.0   // lacunarity
        );
        rowArr.push({ biome: getBiome(elevation), elevation });
      }
      this.grid.push(rowArr);
    }
  }

  /**
   * Renderiza sólo los tiles visibles dentro del viewport.
   *
   * @param {CanvasRenderingContext2D} ctx
   * @param {Camera} camera
   */
  draw(ctx, camera) {
    const ts = this.tileSize * camera.zoom;

    // Calculamos qué tiles son visibles (culling)
    const startCol = Math.max(0, Math.floor(-camera.x / ts));
    const startRow = Math.max(0, Math.floor(-camera.y / ts));
    const endCol   = Math.min(this.cols, Math.ceil((-camera.x + camera.viewW) / ts) + 1);
    const endRow   = Math.min(this.rows, Math.ceil((-camera.y + camera.viewH) / ts) + 1);

    for (let row = startRow; row < endRow; row++) {
      for (let col = startCol; col < endCol; col++) {
        const cell = this.grid[row][col];
        const screenX = Math.round(col * ts + camera.x);
        const screenY = Math.round(row * ts + camera.y);

        // Fill principal del bioma
        ctx.fillStyle = cell.biome.color;
        ctx.fillRect(screenX, screenY, Math.ceil(ts), Math.ceil(ts));

        // Sombra sutil en borde inferior-derecho para sensación de profundidad
        if (ts >= 6) {
          const shade = BIOME_SHADE[cell.biome.id];
          ctx.fillStyle = shade;
          ctx.fillRect(screenX + Math.ceil(ts) - 1, screenY, 1, Math.ceil(ts));
          ctx.fillRect(screenX, screenY + Math.ceil(ts) - 1, Math.ceil(ts), 1);
        }
      }
    }
  }

  /**
   * Devuelve la celda en coordenadas de mundo (px).
   * @param {number} worldX
   * @param {number} worldY
   * @returns {{biome, elevation, col, row}|null}
   */
  getTileAt(worldX, worldY) {
    const col = Math.floor(worldX / this.tileSize);
    const row = Math.floor(worldY / this.tileSize);
    if (col < 0 || col >= this.cols || row < 0 || row >= this.rows) return null;
    return { ...this.grid[row][col], col, row };
  }
}

/* ─────────────────────────────────────────────────────────────
   5. CLASE CAMERA
───────────────────────────────────────────────────────────── */

class Camera {
  /**
   * @param {number} viewW  - Ancho del viewport en px CSS
   * @param {number} viewH  - Alto del viewport en px CSS
   */
  constructor(viewW, viewH) {
    this.viewW  = viewW;
    this.viewH  = viewH;
    this.x      = 0;      // offset horizontal (mueve el mundo, no la cámara)
    this.y      = 0;      // offset vertical
    this.zoom   = 1.0;    // factor de escala
    this.minZoom = 0.25;
    this.maxZoom = 3.0;
  }

  /** Centra la cámara sobre una posición de mundo (px) */
  centerOn(worldX, worldY) {
    this.x = -worldX * this.zoom + this.viewW / 2;
    this.y = -worldY * this.zoom + this.viewH / 2;
  }

  /**
   * Aplica límites para que la cámara no salga del mapa.
   * @param {GameMap} map
   */
  clamp(map) {
    const mapW = map.widthPx  * this.zoom;
    const mapH = map.heightPx * this.zoom;

    const minX = Math.min(0, this.viewW - mapW);
    const minY = Math.min(0, this.viewH - mapH);

    this.x = Math.max(minX, Math.min(0, this.x));
    this.y = Math.max(minY, Math.min(0, this.y));
  }

  /** Actualiza las dimensiones del viewport (llamar en resize) */
  resize(viewW, viewH) {
    this.viewW = viewW;
    this.viewH = viewH;
  }
}

/* ─────────────────────────────────────────────────────────────
   6. SISTEMA DE INPUT (Touch + Mouse)
───────────────────────────────────────────────────────────── */

class InputHandler {
  /**
   * @param {HTMLCanvasElement} canvas
   * @param {Camera} camera
   * @param {GameMap} map
   */
  constructor(canvas, camera, map) {
    this.canvas = canvas;
    this.camera = camera;
    this.map    = map;

    this._drag      = false;
    this._lastX     = 0;
    this._lastY     = 0;
    this._pinchDist = 0;

    // Últimas coordenadas del puntero (para HUD)
    this.pointerWorldX = 0;
    this.pointerWorldY = 0;

    this._bindMouse();
    this._bindTouch();
    this._bindWheel();
  }

  _bindMouse() {
    const c = this.canvas;
    c.addEventListener('mousedown',  e => this._startDrag(e.clientX, e.clientY));
    c.addEventListener('mousemove',  e => {
      this._moveDrag(e.clientX, e.clientY);
      this._updatePointer(e.clientX, e.clientY);
    });
    c.addEventListener('mouseup',    () => this._endDrag());
    c.addEventListener('mouseleave', () => this._endDrag());
  }

  _bindTouch() {
    const c = this.canvas;
    c.addEventListener('touchstart', e => {
      e.preventDefault();
      if (e.touches.length === 1) {
        this._startDrag(e.touches[0].clientX, e.touches[0].clientY);
      } else if (e.touches.length === 2) {
        this._endDrag();
        this._pinchDist = this._getTouchDist(e.touches);
      }
    }, { passive: false });

    c.addEventListener('touchmove', e => {
      e.preventDefault();
      if (e.touches.length === 1) {
        this._moveDrag(e.touches[0].clientX, e.touches[0].clientY);
        this._updatePointer(e.touches[0].clientX, e.touches[0].clientY);
      } else if (e.touches.length === 2) {
        const dist = this._getTouchDist(e.touches);
        const delta = dist / this._pinchDist;
        this._pinchDist = dist;
        this._applyZoom(delta, e.touches[0].clientX, e.touches[0].clientY);
      }
    }, { passive: false });

    c.addEventListener('touchend', () => this._endDrag());
  }

  _bindWheel() {
    this.canvas.addEventListener('wheel', e => {
      e.preventDefault();
      const factor = e.deltaY < 0 ? 1.1 : 0.9;
      this._applyZoom(factor, e.clientX, e.clientY);
    }, { passive: false });
  }

  _startDrag(x, y) {
    this._drag  = true;
    this._lastX = x;
    this._lastY = y;
  }

  _moveDrag(x, y) {
    if (!this._drag) return;
    this.camera.x += x - this._lastX;
    this.camera.y += y - this._lastY;
    this.camera.clamp(this.map);
    this._lastX = x;
    this._lastY = y;
  }

  _endDrag() {
    this._drag = false;
  }

  _getTouchDist(touches) {
    const dx = touches[0].clientX - touches[1].clientX;
    const dy = touches[0].clientY - touches[1].clientY;
    return Math.sqrt(dx * dx + dy * dy);
  }

  /**
   * Zoom con pivot en el punto del puntero.
   */
  _applyZoom(factor, pivotX, pivotY) {
    const cam     = this.camera;
    const oldZoom = cam.zoom;
    const newZoom = Math.max(cam.minZoom, Math.min(cam.maxZoom, oldZoom * factor));

    // Ajustamos offset para que el punto bajo el cursor se mantenga fijo
    cam.x = pivotX - (pivotX - cam.x) * (newZoom / oldZoom);
    cam.y = pivotY - (pivotY - cam.y) * (newZoom / oldZoom);
    cam.zoom = newZoom;
    cam.clamp(this.map);
  }

  _updatePointer(clientX, clientY) {
    // Convertir coords de pantalla a coords de mundo
    this.pointerWorldX = (clientX - this.camera.x) / this.camera.zoom;
    this.pointerWorldY = (clientY - this.camera.y) / this.camera.zoom;
  }
}

/* ─────────────────────────────────────────────────────────────
   7. CLASE PRINCIPAL — GAME
───────────────────────────────────────────────────────────── */

class Game {
  constructor() {
    this.canvas = document.getElementById('gameCanvas');
    this.ctx    = this.canvas.getContext('2d');

    // Semilla aleatoria visible en HUD
    this.seed = Math.floor(Math.random() * 0xFFFFFF);

    // Creamos el mapa (128×128 tiles de 32px → 4096×4096px de mundo)
    this.map = new GameMap({
      cols:     128,
      rows:     128,
      tileSize: 32,
      seed:     this.seed,
      scale:    0.004,
    });

    // Configuramos canvas y cámara
    this._setupCanvas();

    this.camera = new Camera(this._cssW, this._cssH);

    // Centramos la cámara en el centro del mapa al inicio
    this.camera.centerOn(this.map.widthPx / 2, this.map.heightPx / 2);
    this.camera.clamp(this.map);

    // Input
    this.input = new InputHandler(this.canvas, this.camera, this.map);

    // HUD references
    this._hudFps   = document.getElementById('hud-fps');
    this._hudCam   = document.getElementById('hud-cam');
    this._hudTile  = document.getElementById('hud-tile');
    this._hudBiome = document.getElementById('hud-biome');
    this._hudZoom  = document.getElementById('hud-zoom');
    this._seedLbl  = document.getElementById('seed-label');

    if (this._seedLbl) this._seedLbl.textContent = `SEED: ${this.seed.toString(16).toUpperCase()}`;

    // Estado del bucle
    this._lastTime   = 0;
    this._fps        = 0;
    this._fpsCounter = 0;
    this._fpsTimer   = 0;

    // Escuchamos resize
    window.addEventListener('resize', () => this._onResize());

    // Arrancamos el bucle
    requestAnimationFrame(ts => this._loop(ts));
  }

  /* ── Setup de canvas con devicePixelRatio ───────────────── */
  _setupCanvas() {
    const dpr    = window.devicePixelRatio || 1;
    this._cssW   = window.innerWidth;
    this._cssH   = window.innerHeight;
    this._dpr    = dpr;

    // Tamaño CSS
    this.canvas.style.width  = this._cssW + 'px';
    this.canvas.style.height = this._cssH + 'px';

    // Tamaño interno (backing store) multiplicado por DPR para pantallas Retina/HiDPI
    this.canvas.width  = Math.round(this._cssW * dpr);
    this.canvas.height = Math.round(this._cssH * dpr);

    // Escalamos el contexto para que 1 unidad lógica = 1 px CSS
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    // Desactivamos antialiasing para renderizado pixelado nítido
    this.ctx.imageSmoothingEnabled = false;
  }

  _onResize() {
    const dpr  = window.devicePixelRatio || 1;
    const cssW = window.innerWidth;
    const cssH = window.innerHeight;

    this._cssW = cssW;
    this._cssH = cssH;
    this._dpr  = dpr;

    this.canvas.style.width  = cssW + 'px';
    this.canvas.style.height = cssH + 'px';
    this.canvas.width  = Math.round(cssW * dpr);
    this.canvas.height = Math.round(cssH * dpr);
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    this.ctx.imageSmoothingEnabled = false;

    this.camera.resize(cssW, cssH);
    this.camera.clamp(this.map);
  }

  /* ── Bucle principal ──────────────────────────────────────── */
  _loop(timestamp) {
    const dt = timestamp - this._lastTime;
    this._lastTime = timestamp;

    // Contador de FPS
    this._fpsCounter++;
    this._fpsTimer += dt;
    if (this._fpsTimer >= 500) {
      this._fps        = Math.round(this._fpsCounter * 1000 / this._fpsTimer);
      this._fpsCounter = 0;
      this._fpsTimer   = 0;
    }

    this._update(dt);
    this._draw();
    this._updateHUD();

    requestAnimationFrame(ts => this._loop(ts));
  }

  /* ── Update (lógica) ─────────────────────────────────────── */
  _update(/* dt */) {
    // Espacio reservado para lógica futura (colonos, recursos, etc.)
  }

  /* ── Draw ────────────────────────────────────────────────── */
  _draw() {
    const ctx = this.ctx;
    const w   = this._cssW;
    const h   = this._cssH;

    // Fondo oscuro (visible si el mapa es más pequeño que la pantalla)
    ctx.fillStyle = '#0a0f1a';
    ctx.fillRect(0, 0, w, h);

    // Mapa
    this.map.draw(ctx, this.camera);
  }

  /* ── HUD ─────────────────────────────────────────────────── */
  _updateHUD() {
    const cam    = this.camera;
    const worldX = this.input.pointerWorldX;
    const worldY = this.input.pointerWorldY;
    const tile   = this.map.getTileAt(worldX, worldY);

    this._hudFps.textContent   = `FPS: ${this._fps}`;
    this._hudCam.textContent   = `CAM: ${Math.round(-cam.x)}, ${Math.round(-cam.y)}`;
    this._hudZoom.textContent  = `ZOOM: ${cam.zoom.toFixed(2)}x`;

    if (tile) {
      this._hudTile.textContent  = `TILE: ${tile.col}, ${tile.row}`;
      this._hudBiome.textContent = `BIOME: ${tile.biome.name.toUpperCase()}`;
    } else {
      this._hudTile.textContent  = 'TILE: --, --';
      this._hudBiome.textContent = 'BIOME: --';
    }
  }
}

/* ─────────────────────────────────────────────────────────────
   8. ARRANQUE
───────────────────────────────────────────────────────────── */

window.addEventListener('DOMContentLoaded', () => {
  window._game = new Game();
});

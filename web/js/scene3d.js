(function () {
// TideWatch 3D 数字空间（E1）
// 仓库内 Three.js r128（非模块）+ OrbitControls
// 3 个断面各占河道一段：水面颜色/高度随 status/waterLevel 变化，洪水预警闪烁+波动，
// 优先关注红色脉冲光圈（复用 calcPriority），事件状态（OPEN/HANDLING/RECOVERED）以状态牌体现
// 所有数据来自 MQTT tidewatch/+/data 与 tidewatch/events/+，不做轮询

// ===================== 统一约定 =====================
const REACH_DEFS = [
  { id: 'reach-a', name: '上游', x: -22, phase: 0.0 },
  { id: 'reach-b', name: '中游', x: 0,   phase: 1.7 },
  { id: 'reach-c', name: '下游', x: 22,  phase: 3.4 },
];
const REACH_POS = { 'reach-a': '上游', 'reach-b': '中游', 'reach-c': '下游' };

// 水面/标记颜色（E1 规格：正常→蓝）
const WATER_COLORS = {
  '正常': 0x1890ff,
  '高水位警戒': 0xfaad14,
  '洪水预警': 0xf5222d,
  '水质浑浊': 0x13c2c2,
};
const WATER_COLOR_CSS = {
  '正常': '#1890ff', '高水位警戒': '#faad14', '洪水预警': '#f5222d', '水质浑浊': '#13c2c2',
};
const UNKNOWN_COLOR = 0x3a5f8a;

const STATE_API = 'http://localhost:8000/api/state';
const EVENTS_API = 'http://localhost:8001/api/events';

// ===================== 数据状态 =====================
const latestData = { 'reach-a': null, 'reach-b': null, 'reach-c': null };
const latestEvent = { 'reach-a': null, 'reach-b': null, 'reach-c': null }; // 每断面最新事件
const anomalyCount = { 'reach-a': 0, 'reach-b': 0, 'reach-c': 0 };
const events = {};
const lastSeq = {};

let selectedReach = null;
let priorityInfo = null;

// ===================== 辅助 =====================
const clamp01 = (v) => Math.min(1, Math.max(0, v));
const bendZ = (x) => 3.5 * Math.sin(x * 0.12);   // 河道中心线弯曲

function getFlowText(flowLevel) {
  const fallback = { 0: '缓流', 1: '平稳', 2: '湍急', 3: '湍流' };
  const map = (typeof FLOW_LEVELS !== 'undefined') ? FLOW_LEVELS : fallback;
  return map[flowLevel] || '未知';
}

// ===================== Three.js 场景 =====================
let scene, camera, renderer, controls;
let annotationFrameId = null, orderWaterUniform = null, annotationTrianglesLogged = false;
const markers = {};      // reachId -> 标记对象集合
const markerList = [];   // 供拾取

const raycaster = (typeof THREE !== 'undefined') ? new THREE.Raycaster() : null;
const pointer = (typeof THREE !== 'undefined') ? new THREE.Vector2() : null;

function initScene() {
  const container = document.getElementById('container');

  renderer = new THREE.WebGLRenderer({ antialias: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  // 静态构筑物只在首次渲染生成阴影贴图，避免逐帧重绘阴影。
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  renderer.shadowMap.autoUpdate = false;
  renderer.shadowMap.needsUpdate = true;
  const width = container.clientWidth || window.innerWidth, height = container.clientHeight || window.innerHeight;
  renderer.setSize(width, height);
  container.appendChild(renderer.domElement);

  scene = new THREE.Scene();
  scene.background = makeSkyGradientTexture();
  scene.fog = new THREE.Fog(0x0f2233, 90, 190);

  camera = new THREE.PerspectiveCamera(50, width / height, 0.1, 500);
  if (width / height < 1.6) camera.position.set(0, 20, 42);
  else camera.position.set(0, 17, 36);

  if (typeof THREE.OrbitControls === 'function') {
    controls = new THREE.OrbitControls(camera, renderer.domElement);
    controls.target.set(0, 1, 0);
    controls.enableDamping = true;
    controls.dampingFactor = 0.08;
    controls.minDistance = 12;
    controls.maxDistance = 90;
    controls.maxPolarAngle = Math.PI * 0.47;
  }

  // 光照
  scene.add(new THREE.AmbientLight(0xffffff, 0.4));
  const sun = new THREE.DirectionalLight(0xffffff, 0.78);
  sun.position.set(30, 45, 22);
  sun.castShadow = true;
  sun.shadow.mapSize.set(1024, 1024);
  sun.shadow.camera.left = sun.shadow.camera.bottom = -60;
  sun.shadow.camera.right = sun.shadow.camera.top = 60;
  sun.shadow.camera.near = 1;
  sun.shadow.camera.far = 180;
  sun.shadow.bias = -0.0005;
  sun.shadow.camera.updateProjectionMatrix();
  scene.add(sun);

  // 地形沿现有河心下切，岸外保持低频起伏，避免穿出水面。
  const groundGeo = new THREE.PlaneGeometry(160, 90, 120, 60);
  const groundPos = groundGeo.attributes.position;
  const groundColors = [];
  const wetColor = new THREE.Color(0x33402f);
  const grassColor = new THREE.Color(0x37503a);
  const outerColor = new THREE.Color(0x5b6257);
  const waterlineColor = new THREE.Color(0x2a3529);
  for (let i = 0; i < groundPos.count; i++) {
    const x = groundPos.getX(i), z = -groundPos.getY(i);
    const distance = Math.abs(z - bendZ(x));
    const rolling = 2.6 + 0.35 * Math.sin(x * 0.075 + z * 0.04) +
      0.25 * Math.sin(z * 0.13 - x * 0.035) + 0.65 * terrainValueNoise(x * 0.11, z * 0.11);
    const height = 0.25 / 0.65 + rolling * terrainSmoothstep(5, 15, distance) -
      2.0 * (1 - terrainSmoothstep(0, 5, distance));
    groundPos.setZ(i, height);
    // 色带距离从两岸五米河缘起算，水线湿痕只影响颜色。
    const bankDistance = Math.max(0, distance - 5);
    const color = wetColor.clone().lerp(grassColor, terrainSmoothstep(2.5, 3.5, bankDistance));
    color.lerp(outerColor, terrainSmoothstep(13, 15, bankDistance));
    color.lerp(waterlineColor, 1 - terrainSmoothstep(0, 1.2, bankDistance));
    groundColors.push(color.r, color.g, color.b);
  }
  groundGeo.setAttribute('color', new THREE.Float32BufferAttribute(groundColors, 3));
  groundGeo.computeVertexNormals();
  const groundTexture = makeSurfaceNoiseTexture();
  const ground = new THREE.Mesh(groundGeo, new THREE.MeshStandardMaterial({
    vertexColors: true, map: groundTexture, roughnessMap: groundTexture,
    roughness: 0.92, metalness: 0,
  }));
  ground.rotation.x = -Math.PI / 2;
  ground.receiveShadow = true;
  scene.add(ground);
  buildRiverbankGravel(ground);

  // 河道（3 段，每段对应一个断面）+ 断面标记
  REACH_DEFS.forEach((def) => {
    markers[def.id] = buildReach(def);
  });

  // 护岸与跌水堰只在初始化时创建，不参与数据状态更新。
  buildRiverStructures();

  // 水闸（空间对象装饰）
  buildGate(11, bendZ(11));
  buildEngineeringAnnotations(ground);

  new ResizeObserver(onResize).observe(container);
  window.addEventListener('resize', onResize);
  document.addEventListener('visibilitychange', onSceneVisibilityChange);
  animate();
  console.log('[3d] 场景初始化完成');
}

// 用运行时画布生成天空渐变，不加载图片或外部资源。
function makeSkyGradientTexture() {
  const canvas = document.createElement('canvas');
  canvas.width = 2;
  canvas.height = 512;
  const ctx = canvas.getContext('2d');
  const gradient = ctx.createLinearGradient(0, 0, 0, 512);
  gradient.addColorStop(0, '#071019');
  gradient.addColorStop(0.5, '#0d1c2b');
  gradient.addColorStop(1, '#16324a');
  ctx.fillStyle = gradient;
  ctx.fillRect(0, 0, 2, 512);
  const texture = new THREE.CanvasTexture(canvas);
  texture.generateMipmaps = false;
  texture.minFilter = texture.magFilter = THREE.LinearFilter;
  return texture;
}

// 共享低面数几何体生成两岸碎石，索引噪声使每次初始化位置一致。
function buildRiverbankGravel(ground) {
  const geometry = new THREE.IcosahedronGeometry(0.28, 0);
  const material = new THREE.MeshStandardMaterial({ roughness: 0.95, metalness: 0 });
  const stones = new THREE.InstancedMesh(geometry, material, 120);
  stones.name = 'river-bank-gravel';
  const transform = new THREE.Object3D();
  const dark = new THREE.Color(0x6b6b62), light = new THREE.Color(0x8a8a80);
  const color = new THREE.Color();
  const origin = new THREE.Vector3(), down = new THREE.Vector3(0, -1, 0);
  const probe = new THREE.Raycaster(origin, down, 0, 20);
  const noise = (index) => {
    const value = Math.sin(index * 127.1 + 311.7) * 43758.5453;
    return value - Math.floor(value);
  };
  ground.updateMatrixWorld(true);
  let count = 0;
  for (let side = -1; side <= 1; side += 2) {
    for (let i = 0; i < 60; i++) {
      const index = i + (side + 1) * 30;
      const x = -68 + (i + 0.2 + noise(index + 1) * 0.6) * 136 / 60;
      // 避开堰体与闸门；内侧留出墙厚和弯曲接头的安全间距。
      if (Math.abs(x + 8) < 1.2 || Math.abs(x - 11) < 1.2) continue;
      const z = bendZ(x) + side * (3.75 + noise(index + 121) * 0.15);
      origin.set(x, 10, z);
      probe.set(origin, down);
      const hits = probe.intersectObject(ground, false);
      if (!hits.length) continue;
      transform.position.set(x, hits[0].point.y + 0.025, z);
      transform.rotation.set(0, noise(index + 241) * Math.PI * 2, 0);
      transform.scale.set(0.8 + noise(index + 361) * 0.3, 0.48 + noise(index + 481) * 0.08,
        0.8 + noise(index + 601) * 0.3);
      transform.updateMatrix();
      stones.setMatrixAt(count, transform.matrix);
      stones.setColorAt(count, color.copy(dark).lerp(light, noise(index + 721)));
      count++;
    }
  }
  stones.count = count;
  stones.instanceMatrix.needsUpdate = true;
  if (stones.instanceColor) stones.instanceColor.needsUpdate = true;
  stones.receiveShadow = true;
  scene.add(stones);
}

// 平滑插值用于河谷、河岸和植被之间的连续过渡。
function terrainSmoothstep(low, high, value) {
  const t = clamp01((value - low) / (high - low));
  return t * t * (3 - 2 * t);
}

// 确定性二维值噪声只生成地形细节，不参与观测数据或业务判断。
function terrainValueNoise(x, y) {
  const ix = Math.floor(x), iy = Math.floor(y);
  const tx = terrainSmoothstep(0, 1, x - ix), ty = terrainSmoothstep(0, 1, y - iy);
  const hash = (a, b) => {
    const ax = (a % 32 + 32) % 32, by = (b % 32 + 32) % 32;
    const value = Math.sin(ax * 127.1 + by * 311.7) * 43758.5453;
    return value - Math.floor(value);
  };
  const bottom = hash(ix, iy) * (1 - tx) + hash(ix + 1, iy) * tx;
  const top = hash(ix, iy + 1) * (1 - tx) + hash(ix + 1, iy + 1) * tx;
  return bottom * (1 - ty) + top * ty;
}

// 运行时生成可无缝平铺的灰度纹理，供地面粗糙度与水面涟漪使用。
function makeSurfaceNoiseTexture() {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 512;
  const ctx = canvas.getContext('2d');
  const image = ctx.createImageData(512, 512);
  for (let y = 0; y < 512; y++) {
    for (let x = 0; x < 512; x++) {
      const grain = ((x * 374761393 ^ y * 668265263) >>> 0) % 7 - 3;
      const value = 232 + grain + 20 * terrainValueNoise(x / 16, y / 16);
      const i = (y * 512 + x) * 4;
      image.data[i] = image.data[i + 1] = image.data[i + 2] = Math.round(value);
      image.data[i + 3] = 255;
    }
  }
  ctx.putImageData(image, 0, 0);
  const texture = new THREE.CanvasTexture(canvas);
  texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
  texture.repeat.set(8, 8);
  return texture;
}

/** 单段河道水面，保留原几何和业务颜色接口并叠加程序化光照。 */
function buildRiverSegment(def) {
  const geo = new THREE.PlaneGeometry(22, 10, 44, 12);
  const pos = geo.attributes.position;
  for (let i = 0; i < pos.count; i++) {
    const wx = pos.getX(i) + def.x;
    pos.setY(i, pos.getY(i) - bendZ(wx));
  }
  geo.computeVertexNormals();
  const waterColor = new THREE.Color(UNKNOWN_COLOR);
  const mat = new THREE.ShaderMaterial({
    uniforms: {
      time: { value: 0 },
      waterColor: { value: waterColor },
      noiseMap: { value: makeSurfaceNoiseTexture() },
    },
    vertexShader: `
      varying vec3 surfacePosition;
      void main() {
        vec4 world = modelMatrix * vec4(position, 1.0);
        surfacePosition = world.xyz;
        gl_Position = projectionMatrix * viewMatrix * world;
      }
    `,
    fragmentShader: `
      uniform float time;
      uniform vec3 waterColor;
      uniform sampler2D noiseMap;
      varying vec3 surfacePosition;
      void main() {
        vec2 uv = surfacePosition.xz * 0.075;
        vec2 fastUv = uv * 3.7 + vec2(time * 0.035, -time * 0.021);
        vec2 slowUv = uv * 1.9 + vec2(-time * 0.011, time * 0.009);
        float fastNoise = texture2D(noiseMap, fastUv).r;
        float slowNoise = texture2D(noiseMap, slowUv).r;
        vec2 fastGradient = vec2(
          texture2D(noiseMap, fastUv + vec2(0.008, 0.0)).r - fastNoise,
          texture2D(noiseMap, fastUv + vec2(0.0, 0.008)).r - fastNoise);
        vec2 slowGradient = vec2(
          texture2D(noiseMap, slowUv + vec2(0.008, 0.0)).r - slowNoise,
          texture2D(noiseMap, slowUv + vec2(0.0, 0.008)).r - slowNoise);
        vec2 ripple = fastGradient * 0.65 + slowGradient * 0.35;
        vec3 normal = normalize(vec3(ripple.x * 4.0, 1.0, ripple.y * 4.0));
        vec3 viewDir = normalize(cameraPosition - surfacePosition);
        float fresnel = pow(1.0 - max(dot(normal, viewDir), 0.0), 4.0);
        vec3 sunDir = normalize(vec3(0.45, 0.8, 0.32));
        vec3 halfDir = normalize(sunDir + viewDir);
        float highlight = pow(max(dot(normal, halfDir), 0.0), 90.0);
        float bend = 3.5 * sin(surfacePosition.x * 0.12);
        float depth = 1.0 - smoothstep(0.0, 5.0, abs(surfacePosition.z - bend));
        vec3 base = mix(vec3(0.075, 0.38, 0.34), vec3(0.015, 0.13, 0.19), depth);
        base = mix(base, waterColor, 0.24);
        vec3 coldWhite = vec3(0.82, 0.93, 1.0);
        vec3 color = mix(base, coldWhite, fresnel * 0.58) + coldWhite * highlight * 0.7;
        gl_FragColor = vec4(color, 0.85);
      }
    `,
    transparent: true, opacity: 0.85, side: THREE.DoubleSide,
  });
  mat.color = waterColor;
  const mesh = new THREE.Mesh(geo, mat);
  mesh.rotation.x = -Math.PI / 2;
  // 护岸顶高与地形河缘一致，初始水面维持既有水位映射的零点。
  const bankHeight = 0.25 / 0.65;
  const surfaceHeight = bankHeight * 0.65;
  mesh.position.set(def.x, surfaceHeight, 0);
  scene.add(mesh);

  return {
    mesh, geo, mat, def, phase: def.phase,
    curHeight: surfaceHeight, targetHeight: surfaceHeight,
    curAmp: 0.07, targetAmp: 0.07,
  };
}

/** CanvasTexture 文字精灵 */
function makeSprite(canvasW, canvasH, scaleX, scaleY) {
  const canvas = document.createElement('canvas');
  canvas.width = canvasW;
  canvas.height = canvasH;
  const texture = new THREE.CanvasTexture(canvas);
  const sprite = new THREE.Sprite(new THREE.SpriteMaterial({
    map: texture, transparent: true, depthTest: false,
  }));
  sprite.scale.set(scaleX, scaleY, 1);
  sprite.renderOrder = 20;
  return { canvas, texture, sprite };
}

function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

function drawLabel(labelObj, def, d) {
  const ctx = labelObj.canvas.getContext('2d');
  ctx.clearRect(0, 0, 256, 96);
  const color = (d && WATER_COLOR_CSS[d.status]) || '#3a5f8a';
  roundRect(ctx, 0.5, 0.5, 255, 95, 6);
  ctx.fillStyle = 'rgba(10,22,40,0.78)';
  ctx.fill();
  ctx.lineWidth = 1;
  ctx.strokeStyle = color;
  ctx.stroke();
  // 固定画布以两倍绘字，逻辑字号保持 11px，缩小后仍有清晰笔画。
  ctx.save();
  ctx.scale(2, 2);
  ctx.font = '11px ui-monospace, "SF Mono", Menlo, monospace';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = '#a9bdcc';
  ctx.fillText(`${def.id} · ${def.name}`, 8, 15, 112);
  const value = (v) => v === undefined || v === null || String(v).trim() === '' ||
    !Number.isFinite(Number(v)) ? '暂无数据' : String(v);
  const water = value(d && d.waterLevel), turbidity = value(d && d.turbidity);
  const readings = d ? `水位 ${water === '暂无数据' ? water : water + 'm'} · 浊度 ${turbidity === '暂无数据' ? turbidity : turbidity + 'NTU'}` : '暂无数据';
  ctx.fillText(readings, 8, 33, 112);
  ctx.restore();
  labelObj.texture.needsUpdate = true;
}

function drawEventSprite(obj, state) {
  const ctx = obj.canvas.getContext('2d');
  const W = 512, H = 96;
  ctx.clearRect(0, 0, W, H);
  if (!state || state === 'CLOSED') {
    obj.sprite.visible = false;
    return;
  }
  const styles = {
    OPEN:      { bg: 'rgba(245,34,45,.92)',  text: '事件 OPEN · 待处理' },
    HANDLING:  { bg: 'rgba(250,173,20,.95)', text: '事件 HANDLING · 处理中' },
    RECOVERED: { bg: 'rgba(82,196,26,.92)',  text: '✓ 事件已恢复' },
  };
  const st = styles[state] || styles.OPEN;
  roundRect(ctx, 6, 8, W - 12, H - 16, 36);
  ctx.fillStyle = st.bg;
  ctx.fill();
  ctx.fillStyle = '#fff';
  ctx.font = 'bold 38px "PingFang SC", "Microsoft YaHei", sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(st.text, W / 2, H / 2);
  ctx.textAlign = 'left';
  obj.sprite.visible = true;
  obj.texture.needsUpdate = true;
}

// 通过顶点 uniform 平移标注，保持切片和读数牌随水面升降且不逐帧改几何。
function bindAnnotationWaterHeight(material, waterHeight) {
  material.userData.waterHeight = waterHeight;
  material.onBeforeCompile = (shader) => {
    shader.uniforms.annotationWaterHeight = waterHeight;
    shader.vertexShader = 'uniform float annotationWaterHeight;\n' + shader.vertexShader;
    shader.vertexShader = shader.vertexShader.replace('#include <project_vertex>', THREE.ShaderChunk.project_vertex);
    shader.vertexShader = shader.vertexShader.replace('gl_Position = projectionMatrix * mvPosition;',
      'mvPosition.xyz += (viewMatrix * vec4(0.0, annotationWaterHeight - 0.25, 0.0, 0.0)).xyz;\n' +
      'gl_Position = projectionMatrix * mvPosition;');
  };
  material.customProgramCacheKey = () => 'annotation-water-height-v1';
}

// 画布纹理从底部实色渐隐至顶部透明，材质颜色由既有状态接口控制。
function makeSliceGradientTexture() {
  const canvas = document.createElement('canvas');
  canvas.width = 2;
  canvas.height = 128;
  const ctx = canvas.getContext('2d');
  const gradient = ctx.createLinearGradient(0, 0, 0, 128);
  gradient.addColorStop(0, 'rgba(255,255,255,0)');
  gradient.addColorStop(1, 'rgba(255,255,255,1)');
  ctx.fillStyle = gradient;
  ctx.fillRect(0, 0, 2, 128);
  ctx.clearRect(0, 0, 2, 1);
  ctx.fillStyle = 'rgba(255,255,255,1)';
  ctx.fillRect(0, 127, 2, 1);
  const texture = new THREE.CanvasTexture(canvas);
  texture.generateMipmaps = false;
  texture.minFilter = texture.magFilter = THREE.LinearFilter;
  return texture;
}

// 箭头仍复用原锥体和流速位置，用 uniform 贴水面移动，不逐帧新建对象。
function bindFlowArrowPosition(material, position) {
  material.userData.arrowPosition = { value: position };
  material.onBeforeCompile = (shader) => {
    shader.uniforms.arrowPosition = material.userData.arrowPosition;
    shader.vertexShader = 'uniform vec3 arrowPosition;\n' + shader.vertexShader;
    shader.vertexShader = shader.vertexShader.replace('#include <project_vertex>', THREE.ShaderChunk.project_vertex);
    shader.vertexShader = shader.vertexShader.replace('gl_Position = projectionMatrix * mvPosition;',
      'mvPosition.xyz += (viewMatrix * vec4(arrowPosition, 0.0)).xyz;\n' +
      'gl_Position = projectionMatrix * mvPosition;');
  };
  material.customProgramCacheKey = () => 'flow-arrow-position-v1';
}

// 工程标高取模型地形实际坐标；顺序虚线避开闸门、堰体和三块断面切片。
function buildEngineeringAnnotations(ground) {
  const annotations = new THREE.Group();
  annotations.name = 'engineering-annotations';
  const poleGeo = new THREE.CylinderGeometry(0.04, 0.04, 0.8, 6);
  const poleMat = new THREE.MeshBasicMaterial({ color: 0x71879a });
  const elevationLabels = [];
  const origin = new THREE.Vector3(), down = new THREE.Vector3(0, -1, 0);
  const probe = new THREE.Raycaster(origin, down, 0, 20);
  ground.updateMatrixWorld(true);
  for (let x = -30; x <= 30; x += 10) {
    const z = bendZ(x) + 6.2;
    origin.set(x, 10, z);
    probe.set(origin, down);
    const hits = probe.intersectObject(ground, false);
    if (!hits.length) continue;
    const top = hits[0].point.y + 0.8;
    const pole = new THREE.Mesh(poleGeo, poleMat);
    pole.position.set(x, top - 0.4, z);
    const label = makeSprite(128, 48, 1.5, 0.56);
    label.sprite.material.depthWrite = false;
    label.sprite.material.sizeAttenuation = false;
    label.sprite.frustumCulled = false;
    label.sprite.renderOrder = 18;
    label.sprite.position.set(x, top + 0.4, z);
    const ctx = label.canvas.getContext('2d');
    ctx.scale(2, 2);
    ctx.font = '12px ui-monospace, "SF Mono", Menlo, monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = '#71879a';
    ctx.fillText((top >= 0 ? '+' : '') + top.toFixed(1) + 'm', 32, 12);
    label.texture.needsUpdate = true;
    annotations.add(pole, label.sprite);
    elevationLabels.push(label.sprite);
  }
  // 高程文字维持屏幕 12px，仅在容器尺寸改变时调整精灵缩放。
  const resizeLabels = () => {
    const factor = 2 * Math.tan(camera.fov * Math.PI / 360) / Math.max(1, renderer.domElement.clientHeight);
    elevationLabels.forEach(label => label.scale.set(64 * factor, 24 * factor, 1));
  };
  resizeLabels();
  new ResizeObserver(resizeLabels).observe(renderer.domElement.parentElement);
  scene.updateMatrixWorld(true);
  const exclusions = REACH_DEFS.map(def => [def.x - 0.7, def.x + 0.7]);
  scene.children.forEach((object) => {
    if (!object.isGroup || !object.children.some(part => {
      const size = part.geometry && part.geometry.parameters;
      return size && (size.width === 5.8 || size.height === 1.1);
    })) return;
    const bounds = new THREE.Box3().setFromObject(object);
    exclusions.push([bounds.min.x - 0.15, bounds.max.x + 0.15]);
  });
  const points = [];
  for (let i = 0; i < 220; i++) {
    const x0 = -22 + i * 0.2, x1 = x0 + 0.2;
    if (exclusions.some(range => x1 >= range[0] && x0 <= range[1])) continue;
    points.push(new THREE.Vector3(x0, 0.025, bendZ(x0)), new THREE.Vector3(x1, 0.025, bendZ(x1)));
  }
  const geometry = new THREE.BufferGeometry().setFromPoints(points);
  const material = new THREE.LineDashedMaterial({ color: 0x71879a, linewidth: 1,
    dashSize: 0.5, gapSize: 0.35, transparent: true, opacity: 0.45, depthWrite: false, depthTest: false });
  orderWaterUniform = { value: [0.25, 0.25, 0.25] };
  material.onBeforeCompile = (shader) => {
    shader.uniforms.orderWaterHeights = orderWaterUniform;
    shader.vertexShader = 'uniform float orderWaterHeights[3];\n' + shader.vertexShader;
    shader.vertexShader = shader.vertexShader.replace('#include <project_vertex>', THREE.ShaderChunk.project_vertex);
    shader.vertexShader = shader.vertexShader.replace('gl_Position = projectionMatrix * mvPosition;',
      'float reachMix = clamp((position.x + 22.0) / 22.0, 0.0, 2.0);\n' +
      'float reachHeight = reachMix < 1.0 ? mix(orderWaterHeights[0], orderWaterHeights[1], reachMix) : ' +
      'mix(orderWaterHeights[1], orderWaterHeights[2], reachMix - 1.0);\n' +
      'mvPosition.xyz += (viewMatrix * vec4(0.0, reachHeight, 0.0, 0.0)).xyz;\n' +
      'gl_Position = projectionMatrix * mvPosition;');
  };
  material.customProgramCacheKey = () => 'reach-order-water-height-v1';
  const line = new THREE.LineSegments(geometry, material);
  line.name = 'reach-order-line';
  line.frustumCulled = false;
  line.renderOrder = 2;
  line.computeLineDistances();
  annotations.add(line);
  scene.add(annotations);
}

// 后台取消唯一动画回调，回到前台时恢复，避免重复启动动画循环。
function onSceneVisibilityChange() {
  if (document.hidden) {
    if (annotationFrameId !== null) cancelAnimationFrame(annotationFrameId);
    annotationFrameId = null;
  } else if (annotationFrameId === null && renderer) {
    clock.getDelta();
    animate();
  }
}

/** 断面标注：水平光环、横河切片、固定读数牌、事件牌与关注/选中光圈。 */
function buildReach(def) {
  const seg = buildRiverSegment(def);

  const group = new THREE.Group();
  group.position.set(def.x, 0, bendZ(def.x));
  group.userData.reachId = def.id;

  // 低矮监测底座保留 pole 对象，避免实体桩遮住细光柱。
  const pole = new THREE.Mesh(
    new THREE.CylinderGeometry(0.22, 0.32, 0.12, 12),
    new THREE.MeshPhongMaterial({ color: 0x7c8fa8 })
  );
  pole.position.y = 0.06;
  pole.userData.reachId = def.id;
  group.add(pole);

  // 状态信标（颜色 = status）
  const beaconMat = new THREE.MeshPhongMaterial({
    color: UNKNOWN_COLOR, emissive: UNKNOWN_COLOR, emissiveIntensity: 0.35,
  });
  // 隐藏信标实体，保留原 color/emissive 接口作为状态色载体。
  const beacon = new THREE.Mesh(new THREE.SphereGeometry(0.12, 12, 8), beaconMat);
  beacon.position.y = 4.15;
  beacon.userData.reachId = def.id;
  const halo = new THREE.Mesh(new THREE.TorusGeometry(1.8, 0.05, 8, 48),
    new THREE.MeshBasicMaterial({ color: UNKNOWN_COLOR, transparent: true, opacity: 0.55,
      blending: THREE.AdditiveBlending, depthWrite: false }));
  // 标注光效按覆盖层显示，固定低位光环不被透明水面深度遮掉。
  halo.material.depthTest = false;
  halo.renderOrder = 8;
  halo.frustumCulled = false;
  halo.rotation.x = -Math.PI / 2;
  halo.userData.reachId = def.id;
  halo.position.y = 0.25 + 0.025 - beacon.position.y;
  const waterHeight = { value: 0.25 };
  bindAnnotationWaterHeight(halo.material, waterHeight);
  beacon.material.visible = false;
  beacon.add(halo);
  group.add(beacon);

  // 原 gauge 字段改为横河切片，保留 material.color 接口与消息更新路径。
  const gauge = new THREE.Mesh(new THREE.PlaneGeometry(6.4, 3.2),
    new THREE.MeshBasicMaterial({ color: UNKNOWN_COLOR, map: makeSliceGradientTexture(),
      transparent: true, opacity: 0.16, depthWrite: false, side: THREE.DoubleSide }));
  const banks = riverBankCrossings(def.x, bendZ(def.x));
  const span = banks[1] - banks[0] - banks[2] * 2 - 0.3;
  const across = (banks[0] + banks[1]) / 2;
  const angle = crossRiverAngle(def.x);
  gauge.rotation.y = angle;
  gauge.scale.x = span / 6.4;
  gauge.position.set(Math.cos(angle) * across, 0.25 + 1.6, -Math.sin(angle) * across);
  gauge.userData.reachId = def.id;
  gauge.name = 'reach-slice-' + def.id;
  gauge.frustumCulled = false;
  gauge.renderOrder = 4;
  bindAnnotationWaterHeight(gauge.material, waterHeight);
  group.add(gauge);

  // 大号隐形点击热区（方便拾取）
  const hitArea = new THREE.Mesh(
    new THREE.CylinderGeometry(1.6, 1.6, 7, 10),
    new THREE.MeshBasicMaterial({ transparent: true, opacity: 0, depthWrite: false })
  );
  hitArea.position.y = 3.5;
  hitArea.userData.reachId = def.id;
  group.add(hitArea);

  // 标签（CanvasTexture sprite）
  const label = makeSprite(256, 96, 4.2, 1.6);
  label.sprite.position.set(0, 0.25 + 3.2 + 0.8 + 0.12, 0);
  label.sprite.material.depthWrite = false;
  label.sprite.frustumCulled = false;
  bindAnnotationWaterHeight(label.sprite.material, waterHeight);
  drawLabel(label, def, null);
  group.add(label.sprite);

  // 事件状态牌
  const evSprite = makeSprite(512, 96, 4.6, 0.86);
  evSprite.sprite.position.set(0, 7.0, 0);
  evSprite.sprite.visible = false;
  group.add(evSprite.sprite);

  // 优先关注脉冲光圈（红）
  const ring = new THREE.Mesh(
    new THREE.TorusGeometry(2.3, 0.14, 10, 56),
    new THREE.MeshBasicMaterial({ color: 0xf5222d, transparent: true, opacity: 0.85 })
  );
  ring.rotation.x = -Math.PI / 2;
  ring.position.y = 0.25 + 0.07 + 0.06;
  bindAnnotationWaterHeight(ring.material, { value: 0.25 });
  ring.visible = false;
  group.add(ring);

  // 选中光圈（白）
  const selRing = new THREE.Mesh(
    new THREE.TorusGeometry(1.75, 0.06, 8, 48),
    new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.85 })
  );
  selRing.rotation.x = -Math.PI / 2;
  selRing.position.y = 0.25 + 0.07 + 0.04;
  bindAnnotationWaterHeight(selRing.material, { value: 0.25 });
  selRing.visible = false;
  group.add(selRing);

  scene.add(group);

  // 水流箭头（flowLevel 越高越快）
  const arrowMesh = new THREE.Mesh(
    new THREE.ConeGeometry(0.32, 1.0, 8),
    new THREE.MeshPhongMaterial({ color: 0xbfe3ff, emissive: 0x21507a, emissiveIntensity: 0.5 })
  );
  arrowMesh.rotation.z = -Math.PI / 2;   // 指向 +x（下游方向）
  arrowMesh.scale.set(0.18, 0.75, 0.75);
  arrowMesh.frustumCulled = false;
  bindFlowArrowPosition(arrowMesh.material, new THREE.Vector3(def.x - 10, 0.315, bendZ(def.x - 10)));
  scene.add(arrowMesh);
  const arrow = { mesh: arrowMesh, x: def.x - 10 + Math.random() * 8, reachId: def.id };

  const obj = {
    def, seg, group, pole, beacon, gauge, hitArea, label, evSprite, ring, selRing, arrow,
    gaugeTarget: 0.2,
  };
  markerList.push(obj);
  return obj;
}

// 河心切线对应的横河方向，供闸门和堰体共用。
function crossRiverAngle(x) {
  return Math.atan2(1, 3.5 * 0.12 * Math.cos(x * 0.12));
}

// 求横河轴与真实护岸段的交点，避免闸柱悬空或堰体穿墙。
function riverBankCrossings(x, z) {
  const wallX = Math.max(-67.5, Math.min(67.5, Math.round((x + 67.5) / 5) * 5 - 67.5));
  const wallAngle = -Math.atan(3.5 * 0.12 * Math.cos(wallX * 0.12));
  const nx = Math.sin(wallAngle), nz = Math.cos(wallAngle);
  const angle = crossRiverAngle(x);
  const projection = nx * Math.cos(angle) - nz * Math.sin(angle);
  const offset = nx * (wallX - x) + nz * (bendZ(wallX) - z);
  const first = (offset - nz * 5) / projection;
  const second = (offset + nz * 5) / projection;
  // 第三项为压顶沿横河轴的半宽，只供静态构筑物定位。
  return [Math.min(first, second), Math.max(first, second), 0.305 / Math.abs(projection)];
}

// 共用原护岸位置，六米箱体交叠；压顶总高控制为 0.40 米。
function buildRiverStructures() {
  const wallMat = new THREE.MeshStandardMaterial({ color: 0x8d8a80, roughness: 0.9, metalness: 0 });
  const capMat = new THREE.MeshStandardMaterial({ color: 0xb8b4a8, roughness: 0.9, metalness: 0 });
  const wallGeo = new THREE.BoxGeometry(6, 1.6, 0.45);
  const capGeo = new THREE.BoxGeometry(6, 0.18, 0.61);
  // 墙身顶高 0.22 米，压顶再抬高 0.18 米，不另外叠加第二套护岸。
  for (let x = -67.5; x <= 67.5; x += 5) {
    const angle = -Math.atan(3.5 * 0.12 * Math.cos(x * 0.12));
    for (let side = -1; side <= 1; side += 2) {
      const wall = new THREE.Mesh(wallGeo, wallMat);
      wall.position.set(x, 0.22 - 1.6 / 2, bendZ(x) + side * 5.0);
      wall.rotation.y = angle;
      wall.castShadow = wall.receiveShadow = true;
      const cap = new THREE.Mesh(capGeo, capMat);
      cap.position.set(x, 0.22 + 0.18 / 2, bendZ(x) + side * 5.0);
      cap.rotation.y = angle;
      cap.castShadow = cap.receiveShadow = true;
      scene.add(wall, cap);
    }
  }

  const weirX = -8, weirZ = bendZ(weirX);
  const banks = riverBankCrossings(weirX, weirZ);
  const left = banks[0] + banks[2] + 0.4;
  const right = banks[1] - banks[2] - 0.4;
  const length = right - left;
  const weir = new THREE.Group();
  weir.position.set(weirX, 0, weirZ);
  weir.rotation.y = crossRiverAngle(weirX);
  const body = new THREE.Mesh(new THREE.BoxGeometry(length, 1.1, 0.35), wallMat);
  body.position.set((left + right) / 2, 0, 0);
  body.castShadow = body.receiveShadow = true;
  weir.add(body);
  const stain = new THREE.Mesh(new THREE.BoxGeometry(length - 0.04, 0.12, 0.03),
    new THREE.MeshStandardMaterial({ color: 0x4f4f47, roughness: 0.9, metalness: 0 }));
  // 局部负 Z 为迎水面；水痕中心按初始水面 0.25 米上方 0.2 米定位。
  stain.position.set((left + right) / 2, 0.25 + 0.2, -0.18);
  stain.castShadow = stain.receiveShadow = true;
  weir.add(stain);
  scene.add(weir);
}

/** 两岸立柱落在压顶，横梁齐顶，闸板下沿没入初始水面 0.3 米。 */
function buildGate(x, z) {
  const gate = new THREE.Group();
  gate.position.set(x, 0, z);
  gate.rotation.y = crossRiverAngle(x);
  const concrete = new THREE.MeshStandardMaterial({ color: 0xb8b4a8, roughness: 0.88, metalness: 0 });
  const boardMat = new THREE.MeshStandardMaterial({ color: 0xcfd2cc, roughness: 0.88, metalness: 0 });
  const banks = riverBankCrossings(x, z);
  const pillarGeo = new THREE.BoxGeometry(0.5, 3.2, 0.5);
  [banks[0], banks[1]].forEach((dx) => {
    const pillar = new THREE.Mesh(pillarGeo, concrete);
    pillar.position.set(dx, 0.4 + 3.2 / 2, 0);
    gate.add(pillar);
  });
  const crossbeam = new THREE.Mesh(new THREE.BoxGeometry(banks[1] - banks[0] + 0.5, 0.45, 0.5), concrete);
  crossbeam.position.set((banks[0] + banks[1]) / 2, 0.4 + 3.2 - 0.45 / 2, 0);
  const board = new THREE.Mesh(new THREE.BoxGeometry(5.8, 2.2, 0.3), boardMat);
  board.position.y = 0.25 - 0.3 + 2.2 / 2;
  gate.add(crossbeam, board);

  // 固定岸台填补河宽与 5.8 米闸板的差额，板边贴合，基础埋入河床。
  [[banks[0] + 0.25, -2.9], [2.9, banks[1] - 0.25]].forEach((edges) => {
    const abutment = new THREE.Mesh(new THREE.BoxGeometry(edges[1] - edges[0], 2.95, 0.5), concrete);
    abutment.position.set((edges[0] + edges[1]) / 2, -0.8 + 2.95 / 2, 0);
    gate.add(abutment);
  });
  gate.traverse((part) => {
    if (part.isMesh) part.castShadow = part.receiveShadow = true;
  });
  scene.add(gate);
}

// ===================== 状态 → 视觉映射 =====================

function applyReachVisual(reachId) {
  const m = markers[reachId];
  const d = latestData[reachId];
  if (!m) return;

  const status = d ? d.status : null;
  const color = WATER_COLORS[status] || UNKNOWN_COLOR;

  m.seg.mat.color.setHex(color);
  m.beacon.material.color.setHex(color);
  m.beacon.material.emissive.setHex(color);
  m.gauge.material.color.setHex(color);
  m.beacon.children[0].material.color.setHex(color);

  // 水面高度归一化：3.0~10.0 → 0~1（规格公式）
  const norm = d ? clamp01((d.waterLevel - 3.0) / 7.0) : 0;
  m.seg.targetHeight = 0.25 + norm * 1.3;
  m.gaugeTarget = Math.max(0.15, norm * 2.2);
  m.seg.targetAmp = (status === '洪水预警') ? 0.38 : 0.07;

  drawLabel(m.label, m.def, d);
}

function applyEventVisual(reachId) {
  const m = markers[reachId];
  const ev = latestEvent[reachId];
  if (!m) return;
  drawEventSprite(m.evSprite, ev ? ev.state : null);
}

function updatePriority() {
  let best = null;
  REACH_DEFS.forEach((def) => {
    const d = latestData[def.id];
    if (!d) return;
    const score = calcPriority(d.status, d.flowLevel, anomalyCount[def.id]);
    if (best === null || score > best.score) {
      best = { reachId: def.id, score: score };
    }
  });
  priorityInfo = best;
  REACH_DEFS.forEach((def) => {
    const m = markers[def.id];
    if (m) m.ring.visible = !!(best && best.reachId === def.id && best.score > 0);
  });
  const el = document.getElementById('panel-priority');
  if (el) el.textContent = best ? `${best.reachId}（优先度 ${best.score}）` : '—';
}

function updatePanel() {
  const placeholder = document.getElementById('panel-placeholder');
  const body = document.getElementById('panel-body');
  if (!placeholder || !body) return;

  const d = selectedReach ? latestData[selectedReach] : null;
  if (!selectedReach || !d) {
    placeholder.classList.remove('hidden');
    body.classList.add('hidden');
    if (selectedReach) placeholder.textContent = `${selectedReach} 等待数据…`;
    return;
  }
  placeholder.classList.add('hidden');
  body.classList.remove('hidden');

  const set = (id, text) => { const el = document.getElementById(id); if (el) el.textContent = text; };
  set('p-reach', `${selectedReach}（${REACH_POS[selectedReach]}）`);
  set('p-water', `${d.waterLevel} 米`);
  set('p-turbidity', `${d.turbidity} NTU`);
  set('p-flow', `${d.flowLevel} · ${getFlowText(d.flowLevel)}`);
  set('p-time', d.time || '—');

  const stEl = document.getElementById('p-status');
  const color = WATER_COLOR_CSS[d.status] || '#6b7280';
  if (stEl) stEl.innerHTML = `<span class="chip" style="background:${color}">${d.status}</span>`;

  const evEl = document.getElementById('p-event');
  if (!evEl) return;
  const ev = latestEvent[selectedReach];
  if (!ev || ev.state === 'CLOSED') {
    evEl.textContent = '无';
  } else {
    const colors = { OPEN: '#f5222d', HANDLING: '#faad14', RECOVERED: '#52c41a' };
    const labels = { OPEN: 'OPEN 待处理', HANDLING: 'HANDLING 处理中', RECOVERED: '已恢复' };
    evEl.innerHTML = `<span class="chip" style="background:${colors[ev.state]}">${labels[ev.state]}</span>`;
  }
}

function selectReach(reachId) {
  if (!markers[reachId]) return;
  selectedReach = reachId;
  REACH_DEFS.forEach((def) => {
    const m = markers[def.id];
    if (m) m.selRing.visible = (def.id === reachId);
  });
  updatePanel();
  if (typeof window.monitorReachSelected === 'function') window.monitorReachSelected(reachId);
  console.log(`[3d] 选中断面: ${reachId}`);
}

// ===================== 交互（Raycaster） =====================

function updatePointer(e) {
  const rect = renderer.domElement.getBoundingClientRect();
  pointer.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
  pointer.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
}

function pickReach(e) {
  if (!raycaster || !camera) return null;
  updatePointer(e);
  raycaster.setFromCamera(pointer, camera);
  const hits = raycaster.intersectObjects(markerList.map((m) => m.group), true);
  for (const h of hits) {
    if (h.object.userData.reachId) return h.object.userData.reachId;
  }
  return null;
}

function initInteraction() {
  const tt = document.getElementById('tooltip');
  const el = renderer.domElement;

  el.addEventListener('pointermove', (e) => {
    const rid = pickReach(e);
    if (!tt) { el.style.cursor = rid ? 'pointer' : 'grab'; return; }
    if (rid) {
      const d = latestData[rid];
      tt.innerHTML = d
        ? `<b>${rid}（${REACH_POS[rid]}）</b><br>${d.status} · 水位 ${d.waterLevel} 米 · 浊度 ${d.turbidity} NTU`
        : `<b>${rid}（${REACH_POS[rid]}）</b><br>等待数据…`;
      tt.classList.remove('hidden');
      tt.style.left = Math.min(e.clientX + 16, window.innerWidth - 260) + 'px';
      tt.style.top = (e.clientY + 12) + 'px';
      el.style.cursor = 'pointer';
    } else {
      tt.classList.add('hidden');
      el.style.cursor = 'grab';
    }
  });

  // 点击 = 按下/抬起位移小（与 OrbitControls 拖拽区分）
  let downPos = null;
  el.addEventListener('pointerdown', (e) => { downPos = { x: e.clientX, y: e.clientY }; });
  el.addEventListener('pointerup', (e) => {
    if (!downPos) return;
    const moved = Math.hypot(e.clientX - downPos.x, e.clientY - downPos.y);
    downPos = null;
    if (moved > 6) return;   // 拖拽旋转视角，不算点击
    const rid = pickReach(e);
    if (rid) selectReach(rid);
  });
}

// ===================== 动画循环 =====================

const clock = new THREE.Clock();

function animate() {
  if (document.hidden) { annotationFrameId = null; return; }
  annotationFrameId = requestAnimationFrame(animate);
  const dt = Math.min(clock.getDelta(), 0.1);
  const t = clock.elapsedTime;

  REACH_DEFS.forEach((def) => {
    const m = markers[def.id];
    const d = latestData[def.id];

    // 水面整体高度与波动幅度平滑过渡
    m.seg.curHeight += (m.seg.targetHeight - m.seg.curHeight) * Math.min(1, dt * 3);
    m.seg.curAmp += (m.seg.targetAmp - m.seg.curAmp) * Math.min(1, dt * 3);
    m.seg.mesh.position.y = m.seg.curHeight;
    m.seg.mat.uniforms.time.value = t;

    // 顶点波动（洪水预警时幅度加大）
    const posAttr = m.seg.geo.attributes.position;
    for (let i = 0; i < posAttr.count; i++) {
      const wx = posAttr.getX(i) + def.x;
      const wy = posAttr.getY(i);
      const wave = m.seg.curAmp * (Math.sin(wx * 0.9 + t * 2.2 + m.seg.phase) * 0.6 +
                                   Math.sin(wy * 1.4 + t * 1.6) * 0.4);
      posAttr.setZ(i, wave);
    }
    posAttr.needsUpdate = true;

    // 切片和读数牌共用水位 uniform，选中态只平滑更新已有材质透明度。
    m.gauge.material.userData.waterHeight.value = m.seg.curHeight;
    m.gauge.material.opacity += ((selectedReach === def.id ? 0.3 : 0.16) - m.gauge.material.opacity) * Math.min(1, dt * 8);
    if (orderWaterUniform) orderWaterUniform.value[REACH_DEFS.indexOf(def)] = m.seg.curHeight;

    // 光环固定 2.4 秒周期，三个断面错开 0.5 弧度；不保留竖直光束。
    const halo = m.beacon.children[0];
    const brightness = selectedReach === def.id ? 1.6 : 1.0;
    const breath = 1.06 + 0.06 * Math.sin(t * Math.PI * 2 / 2.4 + REACH_DEFS.indexOf(def) * 0.5);
    halo.scale.setScalar(breath);
    halo.material.opacity = 0.55 * brightness;
    m.ring.material.userData.waterHeight.value = m.seg.curHeight + m.seg.curAmp - 0.07;
    m.selRing.material.userData.waterHeight.value = m.seg.curHeight + m.seg.curAmp - 0.07;

    // 优先关注光圈脉冲
    if (m.ring.visible) {
      const p = 1 + 0.12 * Math.sin(t * 4);
      m.ring.scale.set(p, p, 1);
      m.ring.material.opacity = 0.6 + 0.3 * Math.sin(t * 4);
    }

    // 选中光圈旋转
    if (m.selRing.visible) m.selRing.rotation.z = t * 0.8;

    // 水流箭头（flowLevel 越高越快）
    const flow = d ? (d.flowLevel || 0) : 0;
    m.arrow.x += dt * (2.0 + flow * 2.0);
    if (m.arrow.x > def.x + 10) m.arrow.x = def.x - 10;
    m.arrow.mesh.rotation.y = -Math.atan(3.5 * 0.12 * Math.cos(m.arrow.x * 0.12));
    m.arrow.mesh.material.userData.arrowPosition.value.set(m.arrow.x, m.seg.curHeight + 0.065, bendZ(m.arrow.x));
  });

  if (controls) controls.update();
  renderer.render(scene, camera);
  if (!annotationTrianglesLogged) {
    console.log('[3d] 三角形数', renderer.info.render.triangles);
    annotationTrianglesLogged = true;
  }
}

function onResize() {
  const container = document.getElementById('container');
  const width = container.clientWidth || window.innerWidth, height = container.clientHeight || window.innerHeight;
  camera.aspect = width / height;
  camera.updateProjectionMatrix();
  renderer.setSize(width, height);
}

// ===================== MQTT =====================

function onDataMessage(data) {
  if (!data || !markers[data.reachId]) {
    console.warn('[3d] 忽略未知断面消息:', data && data.reachId);
    return;
  }
  const result = judge(data.waterLevel, data.turbidity);
  const status = (result && result.status) ? result.status : result;
  if (status !== data.status) {
    console.warn(`[3d] ${data.reachId} status 不一致: 消息="${data.status}"，规则="${status}"，以规则为准`);
  }
  latestData[data.reachId] = Object.assign({}, data, { status: status });

  if (status !== '正常') {
    anomalyCount[data.reachId] += 1;
  } else {
    anomalyCount[data.reachId] = 0;
  }

  applyReachVisual(data.reachId);
  updatePriority();
  updatePanel();
  console.log(`[3d] ${data.reachId} 更新: ${status} 水位=${data.waterLevel} 水流=${data.flowLevel}`);
}

function onEventMessage(data) {
  if (!data || !data.eventId || !markers[data.reachId]) return;
  if (data.seq === undefined || data.state === undefined) return;   // 指令回显忽略
  if (lastSeq[data.eventId] !== undefined && data.seq <= lastSeq[data.eventId]) return;
  lastSeq[data.eventId] = data.seq;
  events[data.eventId] = Object.assign(events[data.eventId] || {}, data);

  const cur = latestEvent[data.reachId];
  if (!cur || data.eventId === cur.eventId || (data.open_time || '') > (cur.open_time || '')) {
    latestEvent[data.reachId] = data;
  }
  applyEventVisual(data.reachId);
  updatePanel();
  console.log(`[3d] 事件 ${data.eventId} → ${data.state}（${data.reachId}）`);
}

function setConnStatus(connected) {
  const dot = document.getElementById('conn-dot');
  const text = document.getElementById('conn-text');
  const banner = document.getElementById('disconnect-banner');
  if (dot) {
    dot.classList.remove('connecting');
    dot.classList.toggle('off', !connected);
  }
  if (text) text.textContent = connected ? 'MQTT 已连接' : 'MQTT 未连接';
  if (banner) banner.classList.toggle('hidden', connected);
}

async function fetchInitialState() {
  try {
    const res = await fetch(STATE_API);
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const state = await res.json();
    REACH_DEFS.forEach((def) => {
      if (state[def.id]) {
        const s = state[def.id];
        latestData[def.id] = {
          reachId: def.id, waterLevel: s.waterLevel, turbidity: s.turbidity,
          flowLevel: s.flowLevel, status: s.status, time: s.time,
        };
        applyReachVisual(def.id);
      }
    });
    updatePriority();
    updatePanel();
  } catch (e) {
    console.warn('[3d] 初始状态拉取失败（shared_state 未启动？）：', e.message);
  }
}

async function fetchInitialEvents() {
  try {
    const res = await fetch(EVENTS_API);
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const data = await res.json();
    Object.values(data.events || {}).forEach((ev) => {
      events[ev.eventId] = ev;
      if (typeof ev.seq === 'number') {
        lastSeq[ev.eventId] = Math.max(lastSeq[ev.eventId] || 0, ev.seq);
      }
      const cur = latestEvent[ev.reachId];
      if (!cur || (ev.open_time || '') > (cur.open_time || '')) {
        latestEvent[ev.reachId] = ev;
      }
    });
    REACH_DEFS.forEach((def) => applyEventVisual(def.id));
    updatePanel();
  } catch (e) {
    console.warn('[3d] 初始事件拉取失败（event_manager 未启动？）：', e.message);
  }
}

// ===================== 启动 =====================

function init() {
  try {
    initScene();
  } catch (e) {
    console.error('[3d] 场景初始化失败（WebGL 不可用？）:', e);
    document.getElementById('container').innerHTML =
      '<div style="color:#8ca6c8;padding:40px;font-size:14px">当前环境不支持 WebGL，无法显示 3D 场景</div>';
    return;
  }
  initInteraction();

  TideWatchMQTT.onConnectionChange(setConnStatus);
  TideWatchMQTT.connect();
  TideWatchMQTT.subscribe(onDataMessage);
  TideWatchMQTT.subscribeTopic('tidewatch/events/+', onEventMessage);
  fetchInitialState();
  fetchInitialEvents();

  // 调试/核验钩子
  window.__scene3dDebug = {
    getStates: () => JSON.parse(JSON.stringify(latestData)),
    getPriority: () => priorityInfo ? Object.assign({}, priorityInfo) : null,
    getSelected: () => selectedReach,
    getWaterColor: (rid) => '#' + markers[rid].seg.mat.color.getHexString(),
    getWaterHeight: (rid) => Number(markers[rid].seg.curHeight.toFixed(3)),
    getGaugeHeight: (rid) => Number(markers[rid].gauge.scale.y.toFixed(3)),
    getEventSpriteVisible: (rid) => markers[rid].evSprite.sprite.visible,
    selectReach: (rid) => selectReach(rid),
    projectReach: (rid) => {
      const v = new THREE.Vector3();
      markers[rid].beacon.getWorldPosition(v);
      v.project(camera);
      return {
        x: renderer.domElement.getBoundingClientRect().left + (v.x * 0.5 + 0.5) * renderer.domElement.clientWidth,
        y: renderer.domElement.getBoundingClientRect().top + (-v.y * 0.5 + 0.5) * renderer.domElement.clientHeight,
      };
    },
  };
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', init);
} else {
  init();
}

})();

import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { createSimulatorScene, depthHue } from './sceneManager.js';
import { AXIS_NAMES } from './Bvh.js';

const $ = (id) => document.getElementById(id);

// Setup Scene, Camera, Renderer
const scene = new THREE.Scene();
scene.background = new THREE.Color(0x1a1a1a);

const camera = new THREE.PerspectiveCamera(60, window.innerWidth / window.innerHeight, 0.1, 1000);
camera.position.set(9, 8, 11);

const renderer = new THREE.WebGLRenderer({ antialias: true });
renderer.setSize(window.innerWidth, window.innerHeight);
document.body.appendChild(renderer.domElement);

const controls = new OrbitControls(camera, renderer.domElement);
controls.enableDamping = true;

// Grid & Axes Helpers
scene.add(new THREE.GridHelper(16, 16, 0x444444, 0x222222));
scene.add(new THREE.AxesHelper(3));

// Initialize our Modular Scene Component
const simulator = createSimulatorScene(scene);

// ---------------------------------------------------------------------------
// Simulation state
// ---------------------------------------------------------------------------
const MAX_SPHERES = 32;

let spheres = [
    { x: -4.0, y: 1.0, z: -3.0, r: 1.0 },
    { x: -2.5, y: 1.5, z: -3.5, r: 0.8 },
    { x:  3.0, y: 1.0, z: -2.0, r: 1.2 },
    { x:  4.5, y: 1.2, z:  0.0, r: 0.7 },
    { x: -3.0, y: 1.0, z:  3.0, r: 1.1 },
    { x:  1.0, y: 1.5, z:  4.0, r: 0.9 },
];

let selected = 0;
let seed     = 24;      // seeds RandomInt(0, 2): same seed -> same axis per node while spheres move
let step     = 0;       // number of build events applied so far
let lastData = null;

let playing     = false;
let playSpeed   = 1.5;
let playAccum   = 0;

let currentTargetMode = 0;

// ---------------------------------------------------------------------------
// Handle DOM Inputs & Calculation Sync
// ---------------------------------------------------------------------------
function handleUpdate() {
    const sel = spheres[selected];
    $('r-input').value = sel.r;
    $('r-val').innerText = sel.r.toFixed(1);

    const data = simulator.update(spheres, selected, seed, step);
    step     = data.step;
    lastData = data;

    if (currentTargetMode === 1) controls.target.set(sel.x, sel.y, sel.z);

    $('step-input').max   = data.total;
    $('step-input').value = step;
    $('step-val').innerText = `${step} / ${data.total}`;

    updateOutput(data);
    drawTree(data);
}

const fmt  = (v) => v.toFixed(1);
const fmt3 = (a) => `(${fmt(a[0])}, ${fmt(a[1])}, ${fmt(a[2])})`;

function updateOutput(data) {
    const { bvh, event: ev, node, step, total } = data;
    const sel = spheres[selected];

    $('ev-text').innerText = ev ? ev.text : '(press Next or Right Arrow to start building)';

    if (node) {
        $('node-info').innerText = `#${node.id}  depth ${node.depth}  [${node.start}, ${node.end})  span ${node.span}`;
        $('axis-info').innerText = node.kind === 'inner'
            ? AXIS_NAMES[node.axis]
            : `${AXIS_NAMES[node.axis]} (unused, span <= 2)`;
        $('bbox-info').innerText = node.combineStep < step
            ? `${fmt3(node.bbox.min)} -> ${fmt3(node.bbox.max)}`
            : 'not computed yet';
    } else {
        $('node-info').innerText = '-';
        $('axis-info').innerText = '-';
        $('bbox-info').innerText = '-';
    }

    $('order-info').innerHTML = renderOrder(data);
    $('sph-info').innerText  = `S${selected}  (${fmt(sel.x)}, ${fmt(sel.y)}, ${fmt(sel.z)})  r=${fmt(sel.r)}`;
    $('built-info').innerText = `${bvh.nodes.filter(n => n.combineStep < step).length} / ${bvh.nodes.length}`;
    $('seed-info').innerText  = seed;
}

// objects[] after the current event; the active [start, end) range is highlighted, split halves are coloured
function renderOrder(data) {
    const { event: ev, node, step, total } = data;
    const order    = ev ? ev.order : spheres.map((_, i) => i);
    const building = ev !== null && step < total;

    return order.map((id, idx) => {
        let color = building ? '#666' : '#ddd';
        if (building && idx >= node.start && idx < node.end) {
            color = '#ffff88';
            if (ev.type === 'split') color = idx < node.mid ? '#00ffcc' : '#ff9933';
        }
        const sep = (building && ev.type === 'split' && idx === node.mid) ? ' | ' : (idx === 0 ? '' : ' ');
        return `${sep}<span style="color:${color}">${id}</span>`;
    }).join('');
}

// ---------------------------------------------------------------------------
// 2D tree panel
// ---------------------------------------------------------------------------
function drawTree(data) {
    const svg = $('tree-svg');
    const { bvh, step, total, event: ev } = data;
    const nodes = bvh.nodes;
    if (nodes.length === 0) { svg.innerHTML = ''; return; }

    const SLOT_W = 44, LEVEL_H = 46, R = 7;
    const pos = new Array(nodes.length);
    let slot = 0;
    (function layout(id) {
        const n = nodes[id];
        if (n.kind === 'leaf') { pos[id] = (slot++ + 0.5) * SLOT_W + 4; return; }
        layout(n.left.id);
        layout(n.right.id);
        pos[id] = (pos[n.left.id] + pos[n.right.id]) / 2;
    })(0);

    const W = slot * SLOT_W + 8;
    const H = 16 + bvh.maxDepth * LEVEL_H + 52;
    const py = (id) => 16 + nodes[id].depth * LEVEL_H;
    const css = (depth) => `hsl(${Math.round(depthHue(depth) * 360)}, 85%, 60%)`;
    const activeId = (ev && step < total) ? ev.node : -1;

    let edges = '', circles = '', objs = '';
    nodes.forEach((n) => {
        const x = pos[n.id], y = py(n.id);
        const entered = n.enterStep < step;
        const built   = n.combineStep < step;
        const col     = css(n.depth);

        if (n.kind === 'inner') {
            [n.left, n.right].forEach((c) => {
                const op = nodes[c.id].enterStep < step ? 0.9 : 0.25;
                edges += `<line x1="${x}" y1="${y}" x2="${pos[c.id]}" y2="${py(c.id)}" stroke="#666" stroke-width="1.5" opacity="${op}"/>`;
            });
        } else {
            const ids = n.span === 1 ? [n.left.id] : [n.left.id, n.right.id];
            const assigned = n.leafStep < step;
            ids.forEach((oid, k) => {
                const ox = x + (ids.length === 1 ? 0 : (k === 0 ? -11 : 11));
                const oy = y + 28;
                edges += `<line x1="${x}" y1="${y}" x2="${ox}" y2="${oy - 8}" stroke="#666" stroke-width="1" opacity="${assigned ? 0.9 : 0.2}"/>`;
                objs  += `<rect x="${ox - 9}" y="${oy - 8}" width="18" height="16" rx="3" fill="#1a1a1a" stroke="${assigned ? '#ffff00' : '#444'}" stroke-width="1.2" opacity="${assigned ? 1 : 0.5}"/>`;
                objs  += `<text x="${ox}" y="${oy + 3.5}" text-anchor="middle" font-size="10" font-family="monospace" fill="${assigned ? '#ffff88' : '#666'}">${assigned ? oid : '?'}</text>`;
            });
        }

        const isActive = n.id === activeId;
        circles += `<g data-node="${n.id}" opacity="${entered ? 1 : 0.5}">`
                +  `<title>node #${n.id}  depth ${n.depth}  [${n.start}, ${n.end})</title>`
                +  `<circle cx="${x}" cy="${y}" r="${R}" fill="${built ? col : '#1a1a1a'}" stroke="${isActive ? '#fff' : (entered ? col : '#555')}" stroke-width="${isActive ? 3 : 1.5}"/>`
                +  `</g>`;
    });

    svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
    svg.innerHTML = edges + objs + circles;
}

// Click a node in the tree -> jump to the moment its constructor was entered
$('tree-svg').addEventListener('click', (event) => {
    const g = event.target.closest('[data-node]');
    if (!g || !lastData) return;
    const n = lastData.bvh.nodes[parseInt(g.getAttribute('data-node'), 10)];
    setPlaying(false);
    step = n.enterStep + 1;
    handleUpdate();
});

// ---------------------------------------------------------------------------
// Actions
// ---------------------------------------------------------------------------
function setPlaying(flag) {
    playing = flag;
    playAccum = 0;
    $('btn-play').innerHTML = playing ? '&#10074;&#10074; Pause' : '&#9654; Play';
}

function togglePlay() {
    if (!lastData) return;
    if (!playing && step >= lastData.total) step = 0;   // restart when at the end
    setPlaying(!playing);
    if (playing) handleUpdate();
}

function stepBy(delta) {
    step = Math.max(0, Math.min(lastData.total, step + delta));
    handleUpdate();
}

// Jump to the next / previous moment a bounding box has just been created
function jumpBox(dir) {
    const events = lastData.bvh.events;
    if (dir > 0) {
        let target = lastData.total;
        for (let i = step; i < events.length; i++) {
            if (events[i].type === 'combine') { target = i + 1; break; }
        }
        step = target;
    } else {
        let target = 0;
        for (let i = step - 2; i >= 0; i--) {
            if (events[i].type === 'combine') { target = i + 1; break; }
        }
        step = target;
    }
    handleUpdate();
}

// The tree shape only depends on the sphere count. If the user was looking at the
// finished tree, keep showing the finished tree after adding / removing a sphere.
function keepEnd(fn) {
    const wasAtEnd = lastData && step >= lastData.total;
    fn();
    if (wasAtEnd) step = Infinity;
    handleUpdate();
}

function addSphere() {
    if (spheres.length >= MAX_SPHERES) return;
    const snap = (v, s) => Math.round(v / s) * s;
    keepEnd(() => {
        spheres.push({
            x: snap(Math.random() * 12 - 6, 0.5),
            y: snap(0.5 + Math.random() * 2.5, 0.5),
            z: snap(Math.random() * 12 - 6, 0.5),
            r: snap(0.6 + Math.random() * 0.8, 0.1),
        });
        selected = spheres.length - 1;
    });
}

function removeSphere() {
    if (spheres.length <= 1) return;
    keepEnd(() => {
        spheres.splice(selected, 1);
        selected = Math.min(selected, spheres.length - 1);
    });
}

function selectNext(dir) {
    selected = (selected + dir + spheres.length) % spheres.length;
    handleUpdate();
}

function moveSelected(dx, dy, dz) {
    const s = spheres[selected];
    const round = (v) => Math.round(v * 100) / 100;
    s.x = round(s.x + dx);
    s.y = round(s.y + dy);
    s.z = round(s.z + dz);
    handleUpdate();
}

function setRadius(r) {
    spheres[selected].r = Math.max(0.3, Math.min(3.0, Math.round(r * 10) / 10));
    handleUpdate();
}

function reseed() {
    seed = Math.floor(Math.random() * 9000) + 1000;
    handleUpdate();
}

// ---------------------------------------------------------------------------
// Hook up DOM event listeners
// ---------------------------------------------------------------------------
$('step-input').addEventListener('input', () => {
    setPlaying(false);
    step = parseInt($('step-input').value, 10);
    handleUpdate();
});
$('speed-input').addEventListener('input', () => {
    playSpeed = parseFloat($('speed-input').value);
    $('speed-val').innerText = playSpeed.toFixed(1);
});
$('r-input').addEventListener('input', () => setRadius(parseFloat($('r-input').value)));

const buttons = {
    'btn-prev': () => { setPlaying(false); stepBy(-1); },
    'btn-next': () => { setPlaying(false); stepBy(1); },
    'btn-play': togglePlay,
    'btn-add':  addSphere,
    'btn-del':  removeSphere,
    'btn-seed': reseed,
};
Object.entries(buttons).forEach(([id, fn]) => {
    $(id).addEventListener('click', () => { fn(); $(id).blur(); });
});

// Click a sphere in the scene to select it (a drag is still just an orbit)
const raycaster = new THREE.Raycaster();
let downPos = null;
renderer.domElement.addEventListener('pointerdown', (e) => { downPos = { x: e.clientX, y: e.clientY }; });
renderer.domElement.addEventListener('pointerup', (e) => {
    if (!downPos) return;
    const moved = Math.hypot(e.clientX - downPos.x, e.clientY - downPos.y);
    downPos = null;
    if (moved > 4 || e.button !== 0) return;

    const rect = renderer.domElement.getBoundingClientRect();
    const ndc  = new THREE.Vector2(
        ((e.clientX - rect.left) / rect.width)  * 2 - 1,
       -((e.clientY - rect.top)  / rect.height) * 2 + 1
    );
    raycaster.setFromCamera(ndc, camera);
    const hit = simulator.pickSphere(raycaster);
    if (hit >= 0) { selected = hit; handleUpdate(); }
});

// Global Keyboard Controls
window.addEventListener('keydown', (event) => {
    if (event.ctrlKey || event.metaKey || event.altKey) return;

    // a focused slider / button would also react to arrows and space: drop the focus first
    const tag = event.target && event.target.tagName;
    if (tag === 'BUTTON' || tag === 'INPUT') event.target.blur();

    const move = event.shiftKey ? 0.1 : 0.5;

    switch (event.code) {
        case 'KeyT':
            currentTargetMode = (currentTargetMode + 1) % 2;
            if (currentTargetMode === 0) {
                controls.target.set(0, 0, 0);
                console.log("Camera Target: Origin (0, 0, 0)");
            } else {
                const s = spheres[selected];
                controls.target.set(s.x, s.y, s.z);
                console.log(`Camera Target: Selected Sphere S${selected}`, controls.target);
            }
            break;
        case 'KeyW': console.log(simulator.toggleNodeMaterial());   handleUpdate(); break;
        case 'KeyQ': console.log(simulator.toggleSphereMaterial()); handleUpdate(); break;

        case 'ArrowRight': event.preventDefault(); setPlaying(false); event.shiftKey ? jumpBox(1)  : stepBy(1);  break;
        case 'ArrowLeft':  event.preventDefault(); setPlaying(false); event.shiftKey ? jumpBox(-1) : stepBy(-1); break;
        case 'Home':       event.preventDefault(); setPlaying(false); step = 0;        handleUpdate(); break;
        case 'End':        event.preventDefault(); setPlaying(false); step = Infinity; handleUpdate(); break;
        case 'Space':      event.preventDefault(); togglePlay(); break;

        case 'KeyN': addSphere(); break;
        case 'KeyX':
        case 'Delete': removeSphere(); break;
        case 'KeyB': reseed(); break;
        case 'Tab': event.preventDefault(); selectNext(event.shiftKey ? -1 : 1); break;

        case 'BracketLeft':  setRadius(spheres[selected].r - 0.1); break;
        case 'BracketRight': setRadius(spheres[selected].r + 0.1); break;

        case 'KeyH': moveSelected(-move, 0, 0); break;
        case 'KeyL': moveSelected( move, 0, 0); break;
        case 'KeyK': moveSelected(0, 0, -move); break;
        case 'KeyJ': moveSelected(0, 0,  move); break;
        case 'KeyO': moveSelected(0, -move, 0); break;
        case 'KeyU': moveSelected(0,  move, 0); break;
    }
});

// Window resize handling
window.addEventListener('resize', () => {
    camera.aspect = window.innerWidth / window.innerHeight;
    camera.updateProjectionMatrix();
    renderer.setSize(window.innerWidth, window.innerHeight);
});

// Run Initial Setup
handleUpdate();

// Animation Loop
const clock = new THREE.Clock();
function animate() {
    requestAnimationFrame(animate);
    const dt = Math.min(clock.getDelta(), 0.25);

    if (playing) {
        playAccum += dt * playSpeed;
        while (playAccum >= 1 && playing) {
            playAccum -= 1;
            if (step >= lastData.total) { setPlaying(false); break; }
            step++;
            handleUpdate();
        }
    }

    controls.update();
    renderer.render(scene, camera);
}
animate();
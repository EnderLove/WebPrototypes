import * as THREE from 'three';
import { buildBVH, unionBox, AXIS_NAMES } from './bvh.js';

const AXIS_COLORS = [0xff4444, 0x44ff44, 0x4488ff];   // same as AxesHelper: X red, Y green, Z blue
const AXIS_DIRS   = [new THREE.Vector3(1, 0, 0), new THREE.Vector3(0, 1, 0), new THREE.Vector3(0, 0, 1)];

const COL_IDLE  = 0xffff00;
const COL_RANGE = 0xffff88;
const COL_LEFT  = 0x00ffcc;
const COL_RIGHT = 0xff9933;
const COL_LEAF  = 0xffffff;
const COL_BBOX  = 0xffaaff;   // the sphere's own AABB (same pink as the bbox simulator)
const COL_SEL   = 0x00ffcc;

// How each sphere is drawn depending on what the current build step is doing with it
const SPHERE_STYLE = {
    idle:  { color: COL_IDLE,  wire: 0.25, solid: 0.05, box: 0.40, label: 0.90 },
    dim:   { color: COL_IDLE,  wire: 0.06, solid: 0.02, box: 0.12, label: 0.30 },
    range: { color: COL_RANGE, wire: 0.50, solid: 0.12, box: 0.60, label: 1.00 },
    left:  { color: COL_LEFT,  wire: 0.70, solid: 0.18, box: 0.80, label: 1.00 },
    right: { color: COL_RIGHT, wire: 0.70, solid: 0.18, box: 0.80, label: 1.00 },
    leaf:  { color: COL_LEAF,  wire: 0.75, solid: 0.22, box: 0.90, label: 1.00 },
};

// One hue per tree depth (shared with the 2D tree panel)
export function depthHue(depth) { return (depth * 0.17) % 1; }

export function createSimulatorScene(scene) {
    const worldGroup = new THREE.Group();
    scene.add(worldGroup);

    let nodeMode      = 0;      // 0 = wireframe node boxes, 1 = wireframe + translucent faces
    let sphereVisible = true;
    let activeSpheres = 0;

    // Shared geometries
    const sphereGeo   = new THREE.SphereGeometry(1, 32, 16);
    const boxGeo      = new THREE.BoxGeometry(1, 1, 1);
    const boxEdgesGeo = new THREE.EdgesGeometry(boxGeo);
    const ringGeo     = new THREE.TorusGeometry(1, 0.02, 8, 64);

    // ---- Canvas badges (sphere labels, rank numbers, axis label) ----
    const badgeCache = new Map();
    function badgeTexture(text, color, kind) {
        const key = `${kind}|${text}|${color}`;
        let tex = badgeCache.get(key);
        if (tex) return tex;

        const css    = '#' + color.toString(16).padStart(6, '0');
        const canvas = document.createElement('canvas');
        canvas.width  = kind === 'axis' ? 256 : 128;
        canvas.height = kind === 'rank' ? 128 : 64;
        const ctx = canvas.getContext('2d');
        ctx.textAlign    = 'center';
        ctx.textBaseline = 'middle';

        if (kind === 'rank') {
            ctx.fillStyle = 'rgba(18, 18, 18, 0.85)';
            ctx.beginPath(); ctx.arc(64, 64, 52, 0, Math.PI * 2); ctx.fill();
            ctx.lineWidth = 8; ctx.strokeStyle = css; ctx.stroke();
            ctx.font = 'bold 64px monospace';
            ctx.fillStyle = css;
            ctx.fillText(text, 64, 68);
        } else if (kind === 'axis') {
            ctx.font = 'bold 40px monospace';
            ctx.fillStyle = css;
            ctx.fillText(text, 128, 34);
        } else {
            ctx.font = 'bold 34px monospace';
            ctx.fillStyle = css;
            ctx.fillText(text, 64, 34);
        }

        tex = new THREE.CanvasTexture(canvas);
        badgeCache.set(key, tex);
        return tex;
    }

    function makeSprite() {
        const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ transparent: true, depthTest: false }));
        sprite.renderOrder = 10;
        return sprite;
    }

    function setSprite(sprite, text, color, kind) {
        const tex = badgeTexture(text, color, kind);
        if (sprite.material.map !== tex) {
            sprite.material.map = tex;
            sprite.material.needsUpdate = true;
        }
    }

    // ---- Sphere views (one per sphere, pooled by index) ----
    const sphereViews = [];

    function createSphereView(index) {
        const group = new THREE.Group();

        const wire  = new THREE.Mesh(sphereGeo, new THREE.MeshBasicMaterial({ color: COL_IDLE, wireframe: true, transparent: true, opacity: 0.25, depthWrite: false }));
        const solid = new THREE.Mesh(sphereGeo, new THREE.MeshBasicMaterial({ color: COL_IDLE, transparent: true, opacity: 0.05, depthWrite: false }));
        solid.userData.index = index;

        const leafBox = new THREE.LineSegments(boxEdgesGeo, new THREE.LineBasicMaterial({ color: COL_BBOX, transparent: true, opacity: 0.4 }));

        const ring = new THREE.Mesh(ringGeo, new THREE.MeshBasicMaterial({ color: COL_SEL }));
        ring.rotation.x = Math.PI / 2;

        const label = makeSprite();

        group.add(wire, solid, leafBox, ring, label);
        worldGroup.add(group);
        return { group, wire, solid, leafBox, ring, label };
    }

    function styleSphere(view, sphere, index, styleName, isSelected) {
        const st = SPHERE_STYLE[styleName];

        view.wire.position.set(sphere.x, sphere.y, sphere.z);
        view.wire.scale.setScalar(sphere.r);
        view.solid.position.copy(view.wire.position);
        view.solid.scale.setScalar(sphere.r);
        view.wire.visible = view.solid.visible = sphereVisible;

        view.leafBox.position.copy(view.wire.position);
        view.leafBox.scale.setScalar(sphere.r * 2);

        view.ring.position.copy(view.wire.position);
        view.ring.scale.setScalar(sphere.r * 1.02);
        view.ring.visible = isSelected;

        view.label.position.set(sphere.x, sphere.y + sphere.r + 0.35, sphere.z);
        view.label.scale.set(0.9, 0.45, 1);
        setSprite(view.label, `S${index}`, isSelected ? COL_SEL : 0xdddddd, 'label');
        view.label.material.opacity = st.label;

        view.wire.material.color.setHex(st.color);
        view.wire.material.opacity  = st.wire;
        view.solid.material.color.setHex(st.color);
        view.solid.material.opacity = st.solid;
        view.leafBox.material.opacity = st.box;
    }

    // ---- BVH node views (one wireframe box per node, pooled by node id) ----
    const nodeViews = [];

    function createNodeView() {
        const edges = new THREE.LineSegments(boxEdgesGeo, new THREE.LineBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.75 }));
        const fill  = new THREE.Mesh(boxGeo, new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.08, side: THREE.DoubleSide, depthWrite: false }));
        edges.visible = false;
        fill.visible  = false;
        worldGroup.add(edges, fill);
        return { edges, fill };
    }

    // ---- Overlay: sort axis arrow, rank badges, split plane ----
    const axisArrow = new THREE.ArrowHelper(new THREE.Vector3(1, 0, 0), new THREE.Vector3(0, 0, 0), 1, 0xff4444, 0.3, 0.15);
    axisArrow.visible = false;
    worldGroup.add(axisArrow);

    const axisLabel = makeSprite();
    axisLabel.visible = false;
    worldGroup.add(axisLabel);

    const planeMesh  = new THREE.Mesh(boxGeo, new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.15, side: THREE.DoubleSide, depthWrite: false }));
    const planeEdges = new THREE.LineSegments(boxEdgesGeo, new THREE.LineBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.6 }));
    planeMesh.visible = planeEdges.visible = false;
    worldGroup.add(planeMesh, planeEdges);

    const rankSprites = [];
    function getRankSprite(i) {
        while (rankSprites.length <= i) {
            const s = makeSprite();
            s.renderOrder = 20;
            s.visible = false;
            worldGroup.add(s);
            rankSprites.push(s);
        }
        return rankSprites[i];
    }

    function hideOverlay() {
        axisArrow.visible = axisLabel.visible = planeMesh.visible = planeEdges.visible = false;
        rankSprites.forEach(s => { s.visible = false; });
    }

    const tmpColor = new THREE.Color();

    // -----------------------------------------------------------------------
    // update: rebuild the BVH for the current spheres and draw it as it looks
    // after `step` events have been applied (0 = nothing done yet).
    // -----------------------------------------------------------------------
    function update(spheres, selectedIndex, seed, step) {
        const bvh   = buildBVH(spheres, seed);
        const total = bvh.events.length;
        step = Math.max(0, Math.min(total, step));

        const ev       = step > 0 ? bvh.events[step - 1] : null;
        const node     = ev ? bvh.nodes[ev.node] : null;
        const building = ev !== null && step < total;

        // ---- what is the current step doing with each sphere?
        const state = spheres.map(() => (building ? 'dim' : 'idle'));
        let range = [];
        if (building) {
            range = ev.order.slice(node.start, node.end);
            if (ev.type === 'leaf') {
                range.forEach(id => { state[id] = 'leaf'; });
            } else if (ev.type === 'split') {
                ev.order.slice(node.start, node.mid).forEach(id => { state[id] = 'left'; });
                ev.order.slice(node.mid, node.end).forEach(id => { state[id] = 'right'; });
            } else {
                range.forEach(id => { state[id] = 'range'; });
            }
        }

        // ---- spheres
        while (sphereViews.length < spheres.length) sphereViews.push(createSphereView(sphereViews.length));
        activeSpheres = spheres.length;
        sphereViews.forEach((view, i) => {
            view.group.visible = i < spheres.length;
            if (i < spheres.length) styleSphere(view, spheres[i], i, state[i], i === selectedIndex);
        });

        // ---- BVH node boxes (a node's box exists once its 'combine' event has run)
        while (nodeViews.length < bvh.nodes.length) nodeViews.push(createNodeView());
        nodeViews.forEach((v, i) => {
            const n = bvh.nodes[i];
            const built = n !== undefined && n.combineStep < step;
            if (!built) { v.edges.visible = false; v.fill.visible = false; return; }

            const fresh = ev !== null && ev.type === 'combine' && ev.node === n.id;
            const infl  = 0.04 * (bvh.maxDepth - n.depth + 1);   // keep nested/coincident boxes distinguishable

            const sx = n.bbox.max[0] - n.bbox.min[0] + infl;
            const sy = n.bbox.max[1] - n.bbox.min[1] + infl;
            const sz = n.bbox.max[2] - n.bbox.min[2] + infl;
            const cx = (n.bbox.min[0] + n.bbox.max[0]) / 2;
            const cy = (n.bbox.min[1] + n.bbox.max[1]) / 2;
            const cz = (n.bbox.min[2] + n.bbox.max[2]) / 2;

            tmpColor.setHSL(depthHue(n.depth), 0.85, 0.6);
            if (fresh) tmpColor.setHex(0xffffff);

            v.edges.visible = true;
            v.edges.position.set(cx, cy, cz);
            v.edges.scale.set(sx, sy, sz);
            v.edges.material.color.copy(tmpColor);
            v.edges.material.opacity = fresh ? 1.0 : 0.75;

            v.fill.visible = fresh || nodeMode === 1;
            v.fill.position.set(cx, cy, cz);
            v.fill.scale.set(sx, sy, sz);
            v.fill.material.color.copy(tmpColor);
            v.fill.material.opacity = fresh ? 0.14 : 0.07;
        });

        // ---- overlay for the sort / split phases
        hideOverlay();
        if (building) {
            const sorting = ev.type === 'enter' || ev.type === 'sort' || ev.type === 'split';

            if (node.kind === 'inner' && sorting) {
                const ids  = ev.order.slice(node.start, node.end);
                let rBox   = bvh.boxes[ids[0]];
                for (let i = 1; i < ids.length; i++) rBox = unionBox(rBox, bvh.boxes[ids[i]]);
                const ax   = node.axis;
                const m    = 0.4;

                // axis arrow along the range, drawn just outside its bounding box
                const origin = [rBox.min[0] - m, rBox.min[1] - m, rBox.min[2] - m];
                origin[ax]   = rBox.min[ax];
                const len    = Math.max(1, rBox.max[ax] - rBox.min[ax]);
                axisArrow.position.set(origin[0], origin[1], origin[2]);
                axisArrow.setDirection(AXIS_DIRS[ax]);
                axisArrow.setLength(len, 0.3, 0.15);
                axisArrow.setColor(AXIS_COLORS[ax]);
                axisArrow.visible = true;

                const tip = origin.slice();
                tip[ax] += len + 0.7;
                axisLabel.position.set(tip[0], tip[1], tip[2]);
                axisLabel.scale.set(1.6, 0.4, 1);
                setSprite(axisLabel, `sort ${AXIS_NAMES[ax]}`, AXIS_COLORS[ax], 'axis');
                axisLabel.visible = true;

                if (ev.type === 'sort' || ev.type === 'split') {
                    // rank badge on the face of each sphere that carries its bbox.min[axis]
                    ids.forEach((id, j) => {
                        const s  = spheres[id];
                        const p  = [s.x, s.y, s.z];
                        p[ax]   -= s.r;
                        const sp = getRankSprite(j);
                        let col  = 0xffffff;
                        if (ev.type === 'split') col = (node.start + j) < node.mid ? COL_LEFT : COL_RIGHT;
                        setSprite(sp, String(j + 1), col, 'rank');
                        sp.position.set(p[0], p[1], p[2]);
                        sp.scale.set(0.55, 0.55, 1);
                        sp.visible = true;
                    });
                }

                if (ev.type === 'split') {
                    // split plane halfway between the last "left" key and the first "right" key
                    const key = (id) => bvh.boxes[id].min[ax];
                    const pos = (key(ev.order[node.mid - 1]) + key(ev.order[node.mid])) / 2;
                    const pad = 1.0;
                    const size   = [rBox.max[0] - rBox.min[0] + pad, rBox.max[1] - rBox.min[1] + pad, rBox.max[2] - rBox.min[2] + pad];
                    const center = [(rBox.min[0] + rBox.max[0]) / 2, (rBox.min[1] + rBox.max[1]) / 2, (rBox.min[2] + rBox.max[2]) / 2];
                    center[ax] = pos;
                    size[ax]   = 0.04;
                    planeMesh.position.set(center[0], center[1], center[2]);
                    planeMesh.scale.set(size[0], size[1], size[2]);
                    planeEdges.position.copy(planeMesh.position);
                    planeEdges.scale.copy(planeMesh.scale);
                    planeMesh.visible = planeEdges.visible = true;
                }
            }
        }

        return { bvh, step, total, event: ev, node };
    }

    // Returns the index of the sphere under the ray, or -1
    function pickSphere(raycaster) {
        if (!sphereVisible) return -1;
        const meshes = [];
        for (let i = 0; i < activeSpheres; i++) meshes.push(sphereViews[i].solid);
        const hits = raycaster.intersectObjects(meshes, false);
        return hits.length > 0 ? hits[0].object.userData.index : -1;
    }

    function toggleNodeMaterial() {
        nodeMode = (nodeMode + 1) % 2;
        return nodeMode === 0 ? "Node boxes: wireframe" : "Node boxes: wireframe + translucent";
    }

    function toggleSphereMaterial() {
        sphereVisible = !sphereVisible;
        return sphereVisible ? "Sphere Visible: TRUE" : "Sphere Visible: FALSE";
    }

    return { update, pickSphere, toggleNodeMaterial, toggleSphereMaterial };
}
// ---------------------------------------------------------------------------
// bvh.js - instrumented JS port of BVHNode (bvh.h)
//
// The constructor logic is kept 1:1 with the C++ version:
//   axis = RandomInt(0, 2)        -> drawn for EVERY node, in pre-order
//   span == 1  -> left = right = objects[start]
//   span == 2  -> left = objects[start], right = objects[start + 1]
//   else       -> sort objects[start, end) by bbox.min[axis], then split at
//                 mid = start + span / 2 and recurse on both halves
//   bbox = aabb(left bbox, right bbox)
//
// On top of that, every phase is recorded as an "event" so the UI can replay
// the construction one step at a time (forwards or backwards).
//
// Note: the tree SHAPE only depends on the number of objects (the split is
// always at the middle index). Moving a sphere never changes the shape, only
// which sphere ends up in which node.
// ---------------------------------------------------------------------------

export const AXIS_NAMES = ['X', 'Y', 'Z'];

// Small seeded RNG so "RandomInt(0, 2)" is repeatable while spheres are moved.
export function mulberry32(seed) {
    let a = seed | 0;
    return function () {
        a = (a + 0x6D2B79F5) | 0;
        let t = Math.imul(a ^ (a >>> 15), 1 | a);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

export function sphereBox(s) {
    return {
        min: [s.x - s.r, s.y - s.r, s.z - s.r],
        max: [s.x + s.r, s.y + s.r, s.z + s.r],
    };
}

// aabb(box0, box1) from AABB.h
export function unionBox(a, b) {
    return {
        min: [Math.min(a.min[0], b.min[0]), Math.min(a.min[1], b.min[1]), Math.min(a.min[2], b.min[2])],
        max: [Math.max(a.max[0], b.max[0]), Math.max(a.max[1], b.max[1]), Math.max(a.max[2], b.max[2])],
    };
}

/**
 * Builds the BVH over `spheres` ({x, y, z, r}) and records every phase.
 *
 * Returns:
 *   nodes    - all BVH nodes in pre-order (nodes[0] is the root)
 *   events   - ordered list of { type, node, order, text }
 *              type: 'enter' | 'leaf' | 'sort' | 'split' | 'combine'
 *              order: snapshot of the objects[] vector right after the event
 *   boxes    - per-sphere AABB
 *   order    - final objects[] order
 *   maxDepth - deepest node depth
 */
export function buildBVH(spheres, seed) {
    const rng       = mulberry32(seed);
    const randomInt = (lo, hi) => lo + Math.floor(rng() * (hi - lo + 1));   // inclusive, like RandomInt(0, 2)

    const boxes   = spheres.map(sphereBox);
    const objects = spheres.map((_, i) => i);   // the std::vector<shared_ptr<Hittable>> that is sorted in place
    const nodes   = [];
    const events  = [];
    let maxDepth  = 0;

    const boxOf = (ref) => (ref.type === 'obj' ? boxes[ref.id] : nodes[ref.id].bbox);

    function emit(type, node, text) {
        events.push({ type, node: node.id, order: objects.slice(), text });
        return events.length - 1;
    }

    function build(start, end, depth) {
        const node = {
            id: nodes.length, depth, start, end, span: end - start,
            axis: randomInt(0, 2), mid: -1, kind: 'inner',
            left: null, right: null, bbox: null,
            enterStep: -1, leafStep: -1, sortStep: -1, splitStep: -1, combineStep: -1,
        };
        nodes.push(node);
        maxDepth = Math.max(maxDepth, depth);

        node.enterStep = emit('enter', node,
            `BVHNode(objects, ${start}, ${end})  axis = RandomInt(0,2) = ${AXIS_NAMES[node.axis]}  objectSpan = ${node.span}`);

        if (node.span === 1) {
            node.kind  = 'leaf';
            node.left  = { type: 'obj', id: objects[start] };
            node.right = { type: 'obj', id: objects[start] };
            node.leafStep = emit('leaf', node,
                `objectSpan == 1  ->  left = right = objects[${start}] (S${objects[start]})`);
        }
        else if (node.span === 2) {
            node.kind  = 'leaf';
            node.left  = { type: 'obj', id: objects[start] };
            node.right = { type: 'obj', id: objects[start + 1] };
            node.leafStep = emit('leaf', node,
                `objectSpan == 2  ->  left = objects[${start}] (S${objects[start]}), right = objects[${start + 1}] (S${objects[start + 1]})`);
        }
        else {
            const key    = (i) => boxes[i].min[node.axis];
            const sorted = objects.slice(start, end).sort((a, b) => key(a) - key(b));
            for (let i = 0; i < sorted.length; i++) objects[start + i] = sorted[i];
            node.sortStep = emit('sort', node,
                `std::sort(objects[${start}..${end})) by bbox.min.${AXIS_NAMES[node.axis]}`);

            node.mid = start + Math.floor(node.span / 2);
            node.splitStep = emit('split', node,
                `mid = start + objectSpan / 2 = ${node.mid}  ->  left = [${start}, ${node.mid})  right = [${node.mid}, ${end})`);

            node.left  = { type: 'node', id: build(start, node.mid, depth + 1).id };
            node.right = { type: 'node', id: build(node.mid, end, depth + 1).id };
        }

        node.bbox = unionBox(boxOf(node.left), boxOf(node.right));
        node.combineStep = emit('combine', node,
            'bbox = aabb(left->BoundingBox(), right->BoundingBox())');
        return node;
    }

    if (spheres.length > 0) build(0, spheres.length, 0);

    return { nodes, events, boxes, order: objects, maxDepth };
}
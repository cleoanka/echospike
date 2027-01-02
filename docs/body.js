// 3D jointed bodies on muscles, driven by small spiking networks, and their evolution.
// Y is up, x is forward, z is the body's right. Metres, seconds, kilograms.
//
// Raw stepping, without a brain (for training; in node set global.window = global first):
//   const w = BodySim.world("human")
//   w.nTargets, w.nObs, w.nState, w.nJoints, w.targetNames, w.jointNames, w.sensorNames, w.dt (0.02)
//   w.reset(seed)            standing, with a small random disturbance
//   w.step(targets)          one 50 Hz tick; targets in -1..1: 0 is the rest pose, +-1 the joint limits
//   w.substep(targets)       a quarter of a tick (5 ms), the step at which spiking brains move their muscles
//   w.observe(out)           out[0..3] root quaternion x y z w, [4..6] world up in the root's frame,
//                            [7..9] velocity and [10..12] spin in the root's frame, [13] height of the root
//                            above the floor, then nJoints angles, nJoints speeds (rad, rad/s) and
//                            one load per sensor in body weights (above 0 = touching)
//   w.getState(out), w.setState(array)   root position 3, quaternion 4, spin 3, velocity 3 (world axes),
//                            nJoints angles, nJoints speeds: everything the next step depends on,
//                            apart from pushes that are still being applied
//   BodySim.world("human", { shape: { legs: 1.1 }, params: { spine: 2 } })   other limb sizes, see SHAPES; another trunk or eyes, see TRUNKS, EYES
//   w.setMap(map), w.engine.heightAt(x, z), w.engine.slopeAt(x, z)   generated ground, see BodySim.maps
//   w.push(link, point, impulse, seconds = 0.1)   N s at a world point; link 0 is the root
//   w.kick(dir, strength)    the page's kick: strength 1 changes the body's velocity by about 1.2 m/s
//   w.load({ ...brain, getup: secondBrain }), w.env.autoGetUp, w.env.getUp = true   see lie() below
//   w.load({ ...brain, flip: thirdBrain }), w.env.startFlip = true   see leap() below; the orders are 0 until it is over
//   w.load({ ...brain, frontflip: fifthBrain })   the same order makes a running body flip forwards, without stopping
//   w.load({ ...brain, jump: fourthBrain }), w.env.jumpHold = true, then false   see hop() below; the time held sets the height
//   w.tip(direction, angle, spin)   start in mid-fall: lean towards a direction (radians, 0 forward, + right)
//   w.fallen(), w.position (x y z of the root), w.effort (summed |torque| in N m of the last substep)
//   w.env                    gravity, friction, strength, wind, sag, terrain, assist (0..1), and the orders speed (m/s), turn (rad/s), flip (0 or 1)
//   w.engine                 live arrays: base quat rot pos mid q qd vel target torque force load (one entry
//                            group per link, or per touch point or sensor), and for the spiking brain
//                            sense charge inSpk drive noise, net.{vH vM active hidSpk motSpk hidV fired}
//   w.linkNames, w.inputNames, w.wayNames, w.mirror   names, and the index of each one's mirror image
//   w.load(brain), w.tick()  run a spiking brain of the page's format here; engine.noise[target] is added
//                            to its muscle targets, engine.life.phase (rad) is the pacemaker,
//                            engine.life.facing the ordered heading (rad, to the right)
// Arrays may be plain or typed. Nothing is allocated per step.
(() => {
  "use strict";

  /* ---------------------------------------------------------------- body plans */

  // A plan is drawn in the world, in the pose where every joint angle is zero. A link is one hinge
  // and the solids that move with it; a joint with several axes is a chain of massless links.
  // Axis 0 rolls (positive: outward, or to the right), 1 turns (outward, right), 2 pitches
  // (positive swings a hanging limb forward). Muscles: max torque, max speed, stiffness against speed
  // error (kd). A joint with a spring instead of a muscle is passive.
  const X = 0, Y = 1, Z = 2;
  const capsule = (role, a, b, r, mass, more) => ({ role, shape: "capsule", a, b, r, mass, ...more });
  const ball = (role, at, r, mass, more) => ({ role, shape: "sphere", at, r, mass, ...more });
  const box = (role, at, half, mass, more) => ({ role, shape: "box", at, half, mass, ...more });
  const muscle = (name, parent, axis, at, [lo, rest, hi], max, speed, kd, ...solids) =>
    ({ name, parent, axis, at, lo, rest, hi, max, speed, kd, solids });
  // a muscle with a tendon beside it: spring and damping that pull towards the rest angle
  const sprung = (spring, damp, link) => ({ ...link, spring, damp });
  const passive = (name, parent, axis, at, [lo, rest, hi], spring, damp, ...solids) =>
    ({ name, parent, axis, at, lo, rest, hi, spring, damp, solids });

  function human() {
    return {
      key: "human", label: "Human", blurb: "Two legs, arms and a waist. The hardest to balance.",
      minHeight: 0.5, physSteps: 2, assist: 1, hold: true, evolve: { motorPool: 2 }, commands: true, speeds: true, kickLink: "waist", nHidden: 64, long: Y,
      groups: { head: /^neck/, trunk: /^(root|waist|chest)/, arms: /^(shoulder|elbow)/, foot: /^(ankle|toe)/ },
      root: [capsule("pelvis", [0, 0.96, -0.07], [0, 0.96, 0.07], 0.1, 10, { lethal: true })],
      mid: [
        muscle("waist turn", "root", Y, [0, 1.06, 0], [-0.7, 0, 0.7], 100, 8, 12),
        muscle("waist lean", "waist turn", X, [0, 1.06, 0], [-0.5, 0, 0.5], 150, 8, 22),
        muscle("waist", "waist lean", Z, [0, 1.06, 0], [-1, -0.03, 0.4], 200, 10, 22,
               capsule("torso", [0, 1.16, 0], [0, 1.34, 0], 0.125, 22, { lethal: true }),
               capsule("neck", [0, 1.45, 0], [0, 1.51, 0], 0.05, 1),
               ball("head", [0.015, 1.6, 0], 0.1, 4.5, { lethal: true })),
      ],
      sided: s => [
        muscle("hip turn", "root", Y, [0, 0.92, 0.09 * s], [-0.5, 0, 0.7], 80, 12, 8),
        muscle("hip out", "hip turn", X, [0, 0.92, 0.09 * s], [-0.35, 0.02, 0.8], 180, 12, 22),
        muscle("hip", "hip out", Z, [0, 0.92, 0.09 * s], [-0.6, 0.15, 2.1], 250, 14, 22,
               capsule("thigh", [0, 0.86, 0.09 * s], [0, 0.55, 0.09 * s], 0.07, 7.5, { blocks: true })),
        muscle("knee", "hip", Z, [0, 0.49, 0.09 * s], [-2.5, -0.3, 0], 230, 15, 18,
               capsule("shin", [0, 0.44, 0.09 * s], [0, 0.14, 0.09 * s], 0.048, 3.2, { blocks: true })),
        muscle("ankle", "knee", Z, [0, 0.08, 0.09 * s], [-0.8, 0.15, 0.6], 150, 14, 14),
        muscle("ankle out", "ankle", X, [0, 0.08, 0.09 * s], [-0.35, -0.02, 0.35], 60, 10, 6,
               box("foot", [0.03, 0.035, 0.09 * s], [0.095, 0.035, 0.045], 0.9, { senses: ["heel", "ball"], blocks: true })),
        passive("toe", "ankle out", Z, [0.125, 0.03, 0.09 * s], [-0.2, 0, 1], 30, 1,
                box("toe", [0.16, 0.015, 0.09 * s], [0.035, 0.015, 0.042], 0.2, { senses: ["toe", "toe"] })),
        muscle("shoulder", "waist", Z, [0, 1.4, 0.19 * s], [-1.2, 0, 2.9], 80, 14, 7),
        muscle("shoulder out", "shoulder", X, [0, 1.4, 0.19 * s], [-0.2, 0.12, 1.6], 70, 12, 7,
               capsule("upperarm", [0, 1.37, 0.19 * s], [0, 1.15, 0.19 * s], 0.042, 2)),
        muscle("elbow", "shoulder out", Z, [0, 1.11, 0.19 * s], [0, 0.4, 2.4], 50, 15, 4,
               capsule("forearm", [0, 1.07, 0.19 * s], [0, 0.82, 0.19 * s], 0.035, 1.5)),
      ],
    };
  }

  // Softer muscles, two motor neurons per direction, and more sensitive balance for the animals.
  const ANIMAL = { servo: 10, motorPool: 2, tauMuscle: 0.05 };
  const animalScale = { lean: 0.3, spin: 2 };

  function dog() {
    return {
      key: "dog", label: "Dog", blurb: "Four legs, a spine that bends, a loose tail. The first to walk.",
      minHeight: 0.36, nHidden: 48, commands: true, geneClock: true, speeds: true, kickLink: "spine",
      own: ANIMAL, scale: animalScale, long: X,
      groups: { trunk: /^(root|spine)/, head: /^(neck|head)/, tail: /^tail/, foot: /^(wrist|hock)/ },
      root: [capsule("pelvis", [-0.33, 0.61, 0], [-0.1, 0.61, 0], 0.115, 8.5, { lethal: true })],
      mid: [
        sprung(40, 3, muscle("spine turn", "root", Y, [0, 0.62, 0], [-0.4, 0, 0.4], 60, 7, 8)),
        sprung(40, 3, muscle("spine twist", "spine turn", X, [0, 0.62, 0], [-0.35, 0, 0.35], 60, 7, 8)),
        sprung(80, 5, muscle("spine", "spine twist", Z, [0, 0.62, 0], [-0.5, 0, 0.45], 110, 7, 14,
               capsule("torso", [0.08, 0.62, 0], [0.33, 0.62, 0], 0.128, 10, { lethal: true }))),
        sprung(12, 0.8, muscle("neck turn", "spine", Y, [0.4, 0.67, 0], [-0.7, 0, 0.7], 25, 8, 3)),
        sprung(18, 1, muscle("neck", "neck turn", Z, [0.4, 0.67, 0], [-0.7, 0, 0.5], 35, 8, 5,
               capsule("neck", [0.43, 0.7, 0], [0.54, 0.83, 0], 0.058, 1.2))),
        sprung(5, 0.25, muscle("head", "neck", Z, [0.57, 0.87, 0], [-0.6, 0, 0.5], 12, 8, 1.2,
               ball("head", [0.62, 0.89, 0], 0.085, 1.4, { lethal: true }),
               capsule("snout", [0.69, 0.87, 0], [0.78, 0.85, 0], 0.04, 0.3))),
        sprung(4, 0.15, muscle("tail", "root", Z, [-0.45, 0.66, 0], [-0.6, 0, 0.8], 12, 9, 1)),
        sprung(3, 0.12, muscle("tail swing", "tail", Y, [-0.45, 0.66, 0], [-1, 0, 1], 12, 10, 1,
               capsule("tail", [-0.47, 0.67, 0], [-0.61, 0.74, 0], 0.03, 0.35))),
        passive("tail 2 swing", "tail swing", Y, [-0.63, 0.75, 0], [-0.9, 0, 0.9], 1.2, 0.08),
        passive("tail 2", "tail 2 swing", Z, [-0.63, 0.75, 0], [-0.8, 0, 0.8], 3, 0.12,
                capsule("tail", [-0.645, 0.76, 0], [-0.77, 0.84, 0], 0.025, 0.2)),
        passive("tail 3 swing", "tail 2", Y, [-0.785, 0.85, 0], [-0.9, 0, 0.9], 0.4, 0.02),
        passive("tail 3", "tail 3 swing", Z, [-0.785, 0.85, 0], [-0.8, 0, 0.8], 0.8, 0.03,
                capsule("tail", [-0.8, 0.86, 0], [-0.9, 0.95, 0], 0.02, 0.12)),
      ],
      sided: s => [
        muscle("shoulder out", "spine", X, [0.32, 0.58, 0.13 * s], [-0.25, 0.02, 0.6], 60, 9, 14),
        muscle("shoulder", "shoulder out", Z, [0.32, 0.58, 0.13 * s], [-1, 0, 1], 80, 11, 24,
               capsule("thigh", [0.32, 0.55, 0.13 * s], [0.28, 0.36, 0.13 * s], 0.05, 1.5)),
        muscle("elbow", "shoulder", Z, [0.27, 0.32, 0.13 * s], [-0.5, 0, 1.4], 60, 11, 18,
               capsule("shin", [0.275, 0.29, 0.13 * s], [0.31, 0.1, 0.13 * s], 0.036, 0.7, { blocks: true })),
        sprung(18, 0.6, muscle("wrist", "elbow", Z, [0.315, 0.07, 0.13 * s], [-0.8, 0, 0.8], 30, 11, 3.5,
               box("foot", [0.335, 0.025, 0.13 * s], [0.06, 0.025, 0.04], 0.28, { senses: ["front heel", "front toes"] }))),
        muscle("hip out", "root", X, [-0.3, 0.57, 0.12 * s], [-0.25, 0.02, 0.6], 70, 9, 16),
        muscle("hip", "hip out", Z, [-0.3, 0.57, 0.12 * s], [-1, 0, 1], 90, 11, 27,
               capsule("thigh", [-0.29, 0.53, 0.12 * s], [-0.23, 0.36, 0.12 * s], 0.06, 2)),
        muscle("knee", "hip", Z, [-0.21, 0.32, 0.12 * s], [-1.4, 0, 0.5], 65, 11, 20,
               capsule("shin", [-0.225, 0.29, 0.12 * s], [-0.32, 0.1, 0.12 * s], 0.038, 0.8, { blocks: true })),
        sprung(18, 0.6, muscle("hock", "knee", Z, [-0.335, 0.07, 0.12 * s], [-0.8, 0, 0.8], 35, 11, 4,
               box("foot", [-0.315, 0.025, 0.12 * s], [0.06, 0.025, 0.04], 0.28, { senses: ["hind heel", "hind toes"] }))),
      ],
    };
  }

  function raptor() {
    return {
      key: "raptor", label: "Raptor", blurb: "Two legs, and a heavy tail to swing against a fall.",
      minHeight: 0.5, physSteps: 2, assist: 1, nHidden: 48, commands: true, geneClock: true, speeds: true,
      own: ANIMAL, scale: animalScale, long: X,
      groups: { trunk: /^(root|spine)/, head: /^(neck|head)/, tail: /^tail/, arms: /^(shoulder|elbow)/, foot: /^(ankle out|toes)/ },
      root: [capsule("torso", [-0.13, 0.97, 0], [0.41, 1.02, 0], 0.13, 19, { lethal: true })],
      mid: [
        sprung(12, 0.9, muscle("neck turn", "root", Y, [0.47, 1.08, 0], [-0.8, 0, 0.8], 30, 8, 4)),
        sprung(25, 1.8, muscle("neck", "neck turn", Z, [0.47, 1.08, 0], [-0.7, 0, 0.6], 50, 8, 7,
               capsule("neck", [0.49, 1.11, 0], [0.56, 1.21, 0], 0.055, 0.9))),
        passive("neck 2", "neck", Z, [0.575, 1.235, 0], [-0.6, 0, 0.6], 40, 1.8,
                capsule("neck", [0.585, 1.26, 0], [0.62, 1.36, 0], 0.048, 0.7)),
        sprung(6, 0.35, muscle("head", "neck 2", Z, [0.63, 1.4, 0], [-0.6, 0, 0.6], 15, 8, 1.5,
               ball("head", [0.67, 1.43, 0], 0.08, 1.4, { lethal: true }),
               capsule("snout", [0.74, 1.42, 0], [0.87, 1.39, 0], 0.042, 0.4))),
        muscle("tail", "root", Z, [-0.24, 0.98, 0], [-0.7, 0, 0.8], 130, 11, 14),
        muscle("tail swing", "tail", Y, [-0.24, 0.98, 0], [-1, 0, 1], 130, 12, 14,
               capsule("tail", [-0.28, 0.98, 0], [-0.58, 1, 0], 0.065, 3.2)),
        sprung(15, 1.5, muscle("tail 2 swing", "tail swing", Y, [-0.64, 1, 0], [-0.9, 0, 0.9], 50, 12, 5)),
        passive("tail 2", "tail 2 swing", Z, [-0.64, 1, 0], [-0.7, 0, 0.7], 70, 4,
                capsule("tail", [-0.67, 1, 0], [-0.96, 1.03, 0], 0.048, 2)),
        passive("tail 3 swing", "tail 2", Y, [-1.01, 1.03, 0], [-0.9, 0, 0.9], 6, 0.45),
        passive("tail 3", "tail 3 swing", Z, [-1.01, 1.03, 0], [-0.8, 0, 0.8], 10, 0.6,
                capsule("tail", [-1.03, 1.03, 0], [-1.31, 1.07, 0], 0.03, 0.9)),
      ],
      sided: s => [
        muscle("hip turn", "root", Y, [-0.01, 0.95, 0.11 * s], [-0.4, 0, 0.5], 80, 10, 10),
        muscle("hip out", "hip turn", X, [-0.01, 0.95, 0.11 * s], [-0.3, 0.03, 0.7], 160, 10, 34),
        muscle("hip", "hip out", Z, [-0.01, 0.95, 0.11 * s], [-1, 0, 1.2], 200, 12, 40,
               capsule("thigh", [0.01, 0.91, 0.11 * s], [0.15, 0.64, 0.11 * s], 0.07, 4.5, { blocks: true })),
        muscle("knee", "hip", Z, [0.17, 0.6, 0.11 * s], [-1.6, 0, 0.6], 170, 13, 32,
               capsule("shin", [0.15, 0.57, 0.11 * s], [-0.04, 0.29, 0.11 * s], 0.048, 2.2, { blocks: true })),
        muscle("ankle", "knee", Z, [-0.06, 0.25, 0.11 * s], [-0.6, 0, 1.4], 110, 13, 20,
               capsule("shin", [-0.045, 0.22, 0.11 * s], [0.03, 0.09, 0.11 * s], 0.036, 0.8, { blocks: true })),
        muscle("ankle out", "ankle", X, [0.045, 0.055, 0.11 * s], [-0.4, -0.03, 0.4], 40, 10, 5),
        sprung(25, 1, muscle("toes", "ankle out", Z, [0.045, 0.055, 0.11 * s], [-0.8, 0, 0.8], 60, 11, 7,
               box("toe", [0.065, 0.02, 0.11 * s], [0.14, 0.02, 0.065], 0.6, { senses: ["heel", "toes"], blocks: true }))),
        passive("shoulder", "root", Z, [0.41, 0.93, 0.13 * s], [-1.2, 0, 1.4], 2.2, 0.12,
                capsule("upperarm", [0.41, 0.915, 0.13 * s], [0.38, 0.82, 0.13 * s], 0.028, 0.35)),
        passive("elbow", "shoulder", Z, [0.375, 0.8, 0.13 * s], [-0.6, 0, 1.2], 0.8, 0.03,
                capsule("forearm", [0.39, 0.79, 0.13 * s], [0.48, 0.75, 0.13 * s], 0.022, 0.2)),
      ],
    };
  }

  // Other trunks of the same bodies, each for brains that ask for it in their params. Mass, lengths and the place of
  // the root stay.
  const TRUNKS = {
    /* params.spine 2: the human with a chest that bends, leans and turns, and a neck that nods and turns. All five
       have muscles, and their senses and motor neurons come at the end of the lists. */
    spine(plan) {
      const chest = [0, 1.25, 0], neck = [0, 1.44, 0], added = { added: true }, [turn, lean, waist] = plan.mid, [, ...above] = waist.solids;
      return {
        ...plan, kickLink: "chest",
        mid: [turn, lean,
          { ...waist, solids: [capsule("torso", [0, 1.16, 0], chest, 0.125, 11, { lethal: true })] },
          { ...muscle("chest turn", "waist", Y, chest, [-0.3, 0, 0.3], 80, 8, 9), ...added },
          { ...muscle("chest lean", "chest turn", X, chest, [-0.3, 0, 0.3], 120, 8, 16), ...added },
          { ...muscle("chest", "chest lean", Z, chest, [-0.35, 0, 0.35], 150, 8, 17,
                      capsule("torso", chest, [0, 1.34, 0], 0.125, 11, { lethal: true })), ...added },
          { ...muscle("neck turn", "chest", Y, neck, [-0.85, 0, 0.85], 15, 8, 1), ...added },
          { ...muscle("neck", "neck turn", Z, neck, [-0.7, 0, 0.6], 30, 8, 2.5, ...above), ...added }],
        sided: s => plan.sided(s).map(l => (l.parent === "waist" ? { ...l, parent: "chest" } : l)),
      };
    },
    // params.spine 2: the dog with stronger muscles in its spine, everything else the same.
    strong(plan) {
      const drives = { "spine turn": [90, 24], "spine twist": [90, 24], spine: [165, 42] };
      return { ...plan, mid: plan.mid.map(l => (drives[l.name] ? { ...l, max: drives[l.name][0], kd: drives[l.name][1] } : l)) };
    },
    /* params.softSpine: the raptor with a trunk of two halves, held together by springs and dampers; the brain neither
       moves nor feels these two joints. */
    soft(plan) {
      const spot = [0.14, 0.995, 0], quiet = { quiet: true }, front = l => (["neck turn", "shoulder"].includes(l.name) ? { ...l, parent: "spine" } : l);
      return {
        ...plan, rootAt: spot, packLike: plan.root,
        root: [capsule("torso", [-0.13, 0.97, 0], spot, 0.13, 9.5, { lethal: true })],
        mid: [
          { ...passive("spine swing", "root", Y, spot, [-0.3, 0, 0.3], 45, 7), ...quiet },
          { ...passive("spine", "spine swing", Z, spot, [-0.3, 0.24, 0.3], 140, 13, // the rest angle carries the weight of the front half
                       capsule("torso", spot, [0.41, 1.02, 0], 0.13, 9.5, { lethal: true })), ...quiet },
          ...plan.mid.map(front)],
        sided: s => plan.sided(s).map(front),
      };
    },
  };
  const trunkOf = (key, params) => (key === "human" && params?.spine === 2 ? "spine" : key === "dog" && params?.spine === 2 ? "strong" : key === "raptor" && params?.softSpine ? "soft" : "");

  /* params.eyes: sight, for brains that ask for it. Rays start between the eyes and turn with the head: three rows that
     meet flat ground near, in the middle and far ahead when the body stands in the pose of the plan, from left to right.
     Each ray tells how much higher or lower the thing that it meets is than the body expects, see look() below. */
  const EYES = {
    ahead: [0.5, 1.2, 2.5], sideways: [0, 10, 20, 30], // metres, and degrees to either side
    every: 3,    // ticks from look to look
    most: 0.3,   // metres of height difference at which a neuron fires at its fastest
    least: 0.02, // and below which it is silent
    reach: 6, rows: ["near", "middle", "far"],
  };
  const withEyes = params => !!params?.eyes;
  const PLANS = [dog(), raptor(), human()];

  // Settings shared by all bodies.
  const COMMON = {
    // brain: a tick is T substeps of dt
    dt: 0.005, T: 4, dtTick: 0.02, tau: 0.03,
    // muscles: spikes add to an activation that fades with tauMuscle; a motor neuron firing at fullRate
    // asks for its joint's limit, and the muscle follows with a speed of servo times the angle left
    tauMuscle: 0.04, fullRate: 200, servo: 14,
    motorPool: 1, // motor neurons per direction of a joint, whose activations are averaged
    clock: [0.4, 3],         // range of the pacemaker's frequency in Hz, which is a gene, or
    paceClock: [0.65, 0.21], // in a body that takes orders: Hz at rest, and Hz more per ordered m/s
    // a sense fires at every substep when its signal reaches this size
    scale: { lean: 0.4, spin: 3, turn: 2, drift: 1.5, heading: 0.5, load: 0.6, speed: 8 },
    // physics
    physSteps: 1, // per substep of the brain; more keeps momentum better in fast bodies
    gravity: 9.81, friction: 0.9,
    floorK: 4e4, floorC: 400, floorGrip: 5e3, limitK: 1500, limitC: 20, bumpK: 2e4, bumpC: 150,
    // sideways support at assist 1: springs that hold the root's roll, heading and sideways position
    assistRoll: [1500, 150], assistTurn: [600, 80], assistSide: [1000, 300],
    assistHold: [900, 90], // and, for the human, a hold against leaning forward or back
    // random pushes at full strength: change of the body's velocity in m/s, spread over pushTime
    pushFirst: [0.8, 1.8], pushGap: [1.5, 3], pushSize: [0.15, 0.4], pushTime: 0.1, kickSize: 1.2,
    // power use per second at rest, per spike, and per body weight times metre of muscle torque and second
    baseCost: 1, spikeCost: 0.002, effortCost: 2,
    // a life in evolution lasts until a fall or maxTime;
    // fitness = metres walked - price of the spikes - other costs - fallCost
    // price of the spikes = thrift * spikeCost * spikes, as if the brain had priceNeurons neurons, so that
    //         large brains pay for how often a neuron fires and not for their size, and as if the life had
    //         run its full time at the same rate, so that an early fall saves nothing;
    // other costs = thrift * cost of muscles + slipCost * metres slipped + jerkCost * jerk of the muscle
    //         commands + shakeCost * joint shaking above about 6 Hz, but at most half of the metres walked,
    //         so that these do not reward an early fall either;
    // fallCost: metres for a fall, the first number before the lessons with kicks, then the second
    // once there are kicks, the share tumbles of all lives starts in mid-fall: at the hardest kicks the
    // body leans by 25 degrees in a random direction and turns on at 1 rad/s
    tumbles: 0.2,
    maxTime: 15, thrift: 0.02, slipCost: 1, jerkCost: 0.005, priceNeurons: 60, shakeCost: 0.05, fallCost: [1, 10], shakeHertz: 6,
    // orders of a body that takes commands: m/s, rad/s
    // obstacles strewn along the way: how many at most, over how many metres, and how far off the start
    clutter: { most: 24, along: 36, from: 2.5 },
    packDensity: 600, // kg per cubic metre of the pack on the back
    command: { speed: 4, turn: 1 }, lessonSpeed: 1.2,
    terrainHeight: 0.04, // bumps at terrain 1 rise and sink by about this much
  };

  const add = (a, b, k = 1) => a.map((v, i) => v + k * b[i]);
  const dot = (a, b) => a.reduce((s, v, i) => s + v * b[i], 0);

  // Mass, centre and inertia [xx yy zz xy xz yz] of a solid about its own centre.
  function weigh(s) {
    if (s.shape === "capsule") {
      const d = add(s.b, s.a, -1), len = Math.hypot(...d), u = d.map(v => v / len), full = len + 1.4 * s.r;
      const across = s.mass * (full * full / 12 + s.r * s.r / 4), along = s.mass * s.r * s.r / 2, k = along - across;
      return { at: add(s.a, d, 0.5), I: [across + k * u[0] * u[0], across + k * u[1] * u[1], across + k * u[2] * u[2],
                                         k * u[0] * u[1], k * u[0] * u[2], k * u[1] * u[2]] };
    }
    if (s.shape === "sphere") return { at: s.at, I: [1, 1, 1, 0, 0, 0].map(v => v * 0.4 * s.mass * s.r * s.r) };
    const [x, y, z] = s.half.map(v => v * v * s.mass / 3);
    return { at: s.at, I: [y + z, x + z, x + y, 0, 0, 0] };
  }

  // Limb sizes: factors around 1, and 1 is the body as it is drawn. height scales everything; legs, arms and
  // trunk the length of these parts; width how thick the limbs and the trunk are, and how far apart the two sides.
  const SHAPES = [
    { key: "height", label: "Height" }, { key: "legs", label: "Legs" }, { key: "arms", label: "Arms" },
    { key: "trunk", label: "Trunk" }, { key: "width", label: "Width" },
  ].map(s => ({ ...s, min: 0.75, max: 1.3, step: 0.01, value: 1, unit: "x" }));
  function shapeOf(shape) { // all five, held within their limits
    return Object.fromEntries(SHAPES.map(({ key, min, max, value }) => {
      const v = Number(shape?.[key] ?? value);
      return [key, Number.isFinite(v) ? Math.min(Math.max(v, min), max) : value];
    }));
  }
  const bulk = s => (s.shape === "capsule" ? s.r * s.r * (Math.hypot(...add(s.b, s.a, -1)) + 4 * s.r / 3) : s.shape === "sphere" ? s.r ** 3 : s.half[0] * s.half[1] * s.half[2]);
  /* Give the links of a plan other sizes. Every link belongs to a part of the body, and everything that is fixed
     to it, its solids and the joints of the next links, moves away from its own joint by the factors of that part
     along x, y and z. Mass goes with volume. A muscle pulls with its cross-section at a lever as long as it is
     thick, so its torque, its stiffness and the springs of the tendons go with thickness cubed. */
  function resize(links, plan, { height: h, legs, arms, trunk, width }) {
    const thick = h * width, along = (long, side = thick) => [0, 1, 2].map(k => (k === plan.long ? long : side));
    const rules = { // factors along x, y, z and of the radii
      trunk: [along(h * trunk), thick], tail: [[h * trunk, h * trunk, thick], thick], head: [[h, h, h], h],
      legs: [[h * legs, h * legs, thick], thick], arms: [[h * arms, h * arms, thick], thick], foot: [[h, h, thick], h],
    };
    const from = links.map(l => l.at || weigh(l.solids[0]).at), to = [from[0]];
    return links.map((l, i) => {
      const name = l.name.replace(/^(left|right) /, ""), group = Object.keys(plan.groups).find(k => plan.groups[k].test(name)) || "legs";
      const [by, round] = rules[group], above = links.findIndex(p => p.name === l.parent);
      if (i > 0) to[i] = add(to[above], add(from[i], from[above], -1).map((v, k) => v * links[above].by[k]));
      l.by = by;
      const spot = p => add(to[i], add(p, from[i], -1).map((v, k) => v * by[k]));
      const solids = l.solids.map(s => {
        const r = s.r * (s.role === "neck" || s.role === "head" ? h : round);
        const next = s.shape === "capsule" ? { ...s, a: spot(s.a), b: spot(s.b), r } : s.shape === "sphere" ? { ...s, at: spot(s.at), r }
          : { ...s, at: spot(s.at), half: s.half.map((v, k) => v * by[k]) };
        next.mass = s.mass * bulk(next) / bulk(s);
        return next;
      });
      const power = (group === "head" ? h : thick) ** 3, times = {};
      for (const key of ["max", "kd", "spring", "damp"]) if (l[key] !== undefined) times[key] = l[key] * power;
      return { ...l, ...times, at: i > 0 ? to[i] : l.at, solids };
    });
  }

  // Where a pack sits, in the frame of the trunk's link: the edge that stays in place, the way the pack
  // grows from there with its weight, and its proportions. An upright body wears it behind, hanging down
  // from the shoulders; the others have it flat on the back, from the front end of the trunk backwards.
  function packSpot({ at: [x, y, z], turn, size: [r, half] }, link) {
    return Math.abs(turn[4]) > 0.7 ? { link, at: [x - r, y + half + 0.08, z], grow: [-1, -1, 0], shape: [0.155, 0.45, 0.29] }
      : { link, at: [x + half, y + r - 0.02, z], grow: [-1, 1, 0], shape: [1.1, 0.35, 1] };
  }

  // Turn a plan into flat tables for the engine and the page.
  function compile(plan, shape = null, trunk = "", sees = false) {
    let links = [{ name: "root", side: 0, parent: -1, at: plan.rootAt || null, solids: plan.root }];
    for (const l of plan.mid) links.push({ ...l, side: 0 });
    for (const side of [-1, 1]) {
      const label = side < 0 ? "left" : "right", own = new Set(plan.sided(side).map(l => l.name));
      for (const l of plan.sided(side)) {
        links.push({ ...l, side, name: `${label} ${l.name}`, parent: own.has(l.parent) ? `${label} ${l.parent}` : l.parent });
      }
    }
    if (shape) links = resize(links, plan, shape);
    const parts = [], touch = [], sensors = [], blocks = [], out = [];
    links.forEach((l, index) => {
      let mass = 0, com = [0, 0, 0];
      const solids = l.solids.map(s => ({ ...s, ...weigh(s) }));
      for (const s of solids) {
        mass += s.mass;
        com = add(com, s.at, s.mass);
      }
      if (mass) com = com.map(v => v / mass);
      l.at ||= com;
      const I = [0, 0, 0, 0, 0, 0];
      for (const s of solids) {
        const [x, y, z] = add(s.at, com, -1), m = s.mass;
        [m * (y * y + z * z), m * (x * x + z * z), m * (x * x + y * y), -m * x * y, -m * x * z, -m * y * z]
          .forEach((v, i) => { I[i] += v + s.I[i]; });
      }
      const local = p => add(p, l.at, -1);
      const sensor = name => {
        const full = l.side ? `${l.side < 0 ? "left" : "right"} ${name}` : name;
        if (!sensors.some(s => s.name === full)) sensors.push({ name: full, side: l.side, link: index });
        return sensors.findIndex(s => s.name === full);
      };
      for (const s of solids) {
        const at = local(s.at), [rear, front] = (s.senses || []).map(sensor), lethal = s.lethal ? 1 : 0;
        let size, turn = [1, 0, 0, 0, 1, 0, 0, 0, 1];
        const spot = (p, r, sense = -1) => touch.push([index, ...p, r, sense, lethal]);
        if (s.shape === "capsule") {
          const d = add(s.b, s.a, -1), len = Math.hypot(...d), y = d.map(v => v / len);
          let x = add([1, 0, 0], y, -y[0]);
          if (Math.hypot(...x) < 0.3) x = add([0, 1, 0], y, -y[1]);
          x = x.map(v => v / Math.hypot(...x));
          const z = [x[1] * y[2] - x[2] * y[1], x[2] * y[0] - x[0] * y[2], x[0] * y[1] - x[1] * y[0]];
          turn = [x[0], y[0], z[0], x[1], y[1], z[1], x[2], y[2], z[2]];
          size = [s.r, len / 2];
          spot(local(s.a), s.r, rear);
          spot(local(s.b), s.r, front);
          if (s.blocks) blocks.push({ link: index, side: l.side, a: local(s.a), b: local(s.b), r: s.r });
        } else if (s.shape === "sphere") {
          size = [s.r];
          spot(at, s.r, rear);
        } else {
          size = s.half;
          for (const x of [-1, 1]) {
            for (const z of [-1, 1]) {
              spot([at[0] + x * size[0], at[1] - size[1], at[2] + z * size[2]], 0, x < 0 ? rear : front);
            }
          }
          if (s.blocks) {
            const reach = Math.max(size[0] - size[2], 0.001);
            blocks.push({ link: index, side: l.side, a: add(at, [reach, 0, 0], -1), b: add(at, [reach, 0, 0]), r: size[2] });
          }
        }
        parts.push({ link: index, role: s.role, side: l.side, shape: s.shape, size, at, turn });
      }
      const parent = links.findIndex(p => p.name === l.parent);
      out.push({ name: l.name, side: l.side, parent, axis: l.axis ?? 0,
                 // mirrored hinges, so that the same angle means the same on both sides
                 sign: l.axis === 2 ? 1 : l.side ? -l.side : l.axis === 1 ? -1 : 1,
                 off: parent < 0 ? [0, 0, 0] : add(l.at, links[parent].at, -1),
                 mass, com: local(com), inertia: I, lo: l.lo ?? 0, hi: l.hi ?? 0, rest: l.rest ?? 0,
                 max: l.max ?? 1e3, speed: l.speed ?? 1e3, kd: l.kd ?? 0, spring: l.spring ?? 0, damp: l.damp ?? 0 });
    });
    // Where the body can meet an obstacle: the points above, and more along each solid, because a log is
    // thinner than a leg or a foot is long. [link, x, y, z, radius, sensor or -1]
    const feelers = touch.map(t => t.slice(0, 6));
    for (const { link, shape, size, at, turn } of parts) {
      const spot = (x, y, z, r, sense) => feelers.push([link, ...at.map((v, k) => v + turn[3 * k] * x + turn[3 * k + 1] * y + turn[3 * k + 2] * z), r, sense]);
      if (shape === "capsule") for (const y of [-0.5, 0, 0.5]) spot(0, y * size[1], 0, size[0], -1);
      if (shape !== "box") continue;
      const own = touch.filter(t => t[0] === link && t[5] >= 0).map(t => t[5]); // rear and front sensor
      for (const x of [-0.6, -0.2, 0.2, 0.6]) {
        for (const z of [-1, 1]) spot(x * size[0], -size[1], z * size[2], 0, own.length ? own[x < 0 ? 0 : own.length - 1] : -1);
      }
      for (const x of [-1, 1]) spot(x * size[0], size[1], 0, 0, -1); // heel and toe tips from above
    }

    // the points of the arms, which can meet the pack on the back
    const armLinks = new Set(parts.filter(p => /arm$/.test(p.role)).map(p => p.link));
    const armPoints = feelers.map((f, i) => (armLinks.has(f[0]) ? i : -1)).filter(i => i >= 0);

    // legs block each other: every pair of marked solids on opposite sides near the same height
    const pairs = [];
    for (const a of blocks) {
      for (const b of blocks) if (a.side < 0 && b.side > 0) pairs.push([a.link, ...a.a, ...a.b, a.r, b.link, ...b.a, ...b.b, b.r]);
    }

    // how high the middle of the root is above the soles in the pose of the plan; the fall rule goes with it
    const places = [];
    out.forEach((l, i) => { places[i] = l.parent < 0 ? [0, 0, 0] : add(places[l.parent], l.off); });
    const rootHeight = -Math.min(...touch.map(([link, , y, , r]) => places[link][1] + y - r));

    // the solid that carries the pack: with a soft trunk it lies on the back of the undivided trunk
    const kickLink = Math.max(out.findIndex(l => l.name === plan.kickLink), 0);
    const carrier = plan.packLike ? body(plan.key, shape).parts.find(p => p.link === 0) : parts.find(p => p.link === kickLink);

    // Senses and motor neurons come in mirror pairs. The first ones lie on the midline and are
    // their own mirror image, then come all of the left side and all of the right side.
    const mid = ["lean forward", "lean back", "spin forward", "spin back", "drift forward", "drift back"];
    const sided = ["lean", "roll spin", "turn spin", "drift", "heading"];
    const motorMid = [], motorSided = [];
    // A hinge gives two neurons, one per direction. On the midline, bending sideways is a mirror pair.
    const ways = (l, name) => {
      if (l.side === 0 && l.axis !== 2) return [name, name, 1, -1];
      return l.axis === 2 ? [`${name} forward`, `${name} back`, l.side, l.side] : [`${name} out`, `${name} in`, l.side, l.side];
    };
    const enlist = (l, name, midline, sides) => {
      const [plus, minus] = ways(l, name), list = l.side || l.axis !== 2 ? sides : midline;
      for (const n of [plus, minus]) if (!list.includes(n)) list.push(n);
    };
    const bare = name => name.replace(/^(left|right) /, "");
    const inBrain = out.map((l, link) => ({ ...l, link })).filter((l, i) => i > 0 && !links[i].quiet); // the brain knows nothing of the quiet ones
    const first = inBrain.filter(l => !links[l.link].added), last = inBrain.filter(l => links[l.link].added), hinges = [...first, ...last];
    for (const l of first) enlist(l, bare(l.name), mid, sided);
    if (plan.speeds) for (const l of first) enlist(l, `${bare(l.name)} speed`, mid, sided);
    for (const l of hinges) if (l.kd) enlist(l, bare(l.name), motorMid, motorSided);
    for (const s of sensors) {
      const list = s.side ? sided : mid, name = `${bare(s.name)} load`;
      if (!list.includes(name)) list.push(name);
    }
    sided.push("clock A", "clock B");
    if (plan.commands) {
      mid.push("order speed", "order speed fast", "order flip");
      sided.push("order turn");
    }
    for (const name of ["", " speed"]) for (const l of last) enlist(l, bare(l.name) + name, mid, sided);
    // what each ray sees above and below the expected ground; the middle rays are their own mirror images
    if (sees) {
      for (const row of EYES.rows) {
        EYES.sideways.forEach((_, n) => (n ? sided : mid).push(...["higher", "lower"].map(way => `sight ${row}${n ? ` ${n}` : ""} ${way}`)));
      }
    }
    const finder = (midline, sides) => (name, side) =>
      (midline.includes(name) ? midline.indexOf(name) : midline.length + (side > 0 ? sides.length : 0) + sides.indexOf(name));
    const senseAt = finder(mid, sided), motorAt = finder(motorMid, motorSided);
    const pairOf = (l, name, find) => {
      const [plus, minus, a, b] = ways(l, name);
      return { link: l.link, plus: find(plus, a), minus: find(minus, b) };
    };
    // the rays in the frame of the link of the head; their directions are the same for all limb sizes
    const makeEyes = () => {
      const head = parts.find(p => p.role === "head"), [r] = head.size, rays = [];
      const up = shape ? body(plan.key, null, { eyes: true }).eyes.height : places[head.link][1] + head.at[1] + 0.2 * r + rootHeight;
      EYES.rows.forEach((row, n) => {
        for (let k = -EYES.sideways.length + 1; k < EYES.sideways.length; k++) {
          const a = Math.sign(k) * EYES.sideways[Math.abs(k)] * Math.PI / 180, down = Math.atan2(up, EYES.ahead[n]), name = `sight ${row}${k ? ` ${Math.abs(k)}` : ""}`;
          rays.push({ row: n, column: k, dir: [Math.cos(down) * Math.cos(a), -Math.sin(down), Math.cos(down) * Math.sin(a)], plus: senseAt(`${name} higher`, k), minus: senseAt(`${name} lower`, k) });
        }
      });
      return { ...EYES, height: up, link: head.link, from: [head.at[0] + 0.8 * r, head.at[1] + 0.2 * r, head.at[2]], rays };
    };
    const both = names => ["left", "right"].flatMap(s => names.map(n => `${s} ${n}`));
    return {
      key: plan.key, label: plan.label, blurb: plan.blurb, ...COMMON, feelers, armPoints, physSteps: plan.physSteps || COMMON.physSteps,
      ...plan.own, scale: { ...COMMON.scale, ...plan.scale }, geneClock: !!plan.geneClock, links: out, parts, touch, pairs,
      sensors: sensors.map(s => ({ ...s, sense: senseAt(`${bare(s.name)} load`, s.side) })),
      angles: hinges.map(l => pairOf(l, bare(l.name), senseAt)),
      speeds: plan.speeds ? hinges.map(l => pairOf(l, `${bare(l.name)} speed`, senseAt)) : [],
      muscles: hinges.filter(l => l.kd).map(l => pairOf(l, bare(l.name), motorAt)),
      minHeight: shape ? plan.minHeight * rootHeight / bodies[plan.key].rootHeight : plan.minHeight, rootHeight,
      shape: shape || shapeOf(), trunk, eyes: sees ? makeEyes() : null, startAssist: plan.assist || 0, hold: !!plan.hold, evolve: plan.evolve || {}, commands: !!plan.commands,
      kickLink,
      nMid: mid.length, nSided: sided.length, nMidWays: motorMid.length, nSideWays: motorSided.length,
      nIn: mid.length + 2 * sided.length, nMotor: motorMid.length + 2 * motorSided.length, nHidden: plan.nHidden,
      inputNames: [...mid, ...both(sided)], motorNames: [...motorMid, ...both(motorSided)],
      // senses that come from inside, not from the body: pacemaker and orders
      inner: [...mid, ...sided, ...sided].map(n => (/^(clock|order) /.test(n) ? 1 : 0)),
      pack: packSpot(carrier, kickLink),
      // where the engine puts the senses that are not joints
      at: { clock: senseAt("clock A", -1), order: plan.commands ? senseAt("order speed", 0) : -1,
            turn: plan.commands ? senseAt("order turn", -1) : -1 },
    };
  }

  /* ---------------------------------------------------------------- physics and brain of one body */

  const FADE = Math.exp(-0.02 / 0.06); // of the spike counts from which a body foresees its joints, per tick

  // Runs in the page and, as source text, inside the workers, so it uses nothing from outside.
  // It allocates nothing per step.
  function makeEngine(cfg) {
    const { sin, cos, sqrt, abs, min, max, atan2, imul } = Math;
    const { links, touch, pairs, T, dt } = cfg;
    const N = links.length, C = touch.length, NS = cfg.sensors.length, NM = cfg.muscles.length;
    const dtp = dt / cfg.physSteps;
    const vec = pick => Float64Array.from(links, l => pick(l));
    const parent = Int32Array.from(links, l => l.parent), axis = Int32Array.from(links, l => l.axis);
    const sign = vec(l => l.sign), mass = vec(l => l.mass), rest = vec(l => l.rest);
    const lo = vec(l => l.lo), hi = vec(l => l.hi), tMax = vec(l => l.max), vMax = vec(l => l.speed);
    const kd = vec(l => l.kd), spring = vec(l => l.spring), damp = vec(l => l.damp);
    const off = Float64Array.from(links.flatMap(l => l.off)), com = Float64Array.from(links.flatMap(l => l.com));
    const inertia = Float64Array.from(links.flatMap(l => l.inertia));
    // a touch point is [link, x, y, z, radius, sensor or -1, lethal]
    // and the last eight are the corners of the pack, which count only while there is one
    const corners = Array.from({ length: 8 }, () => [cfg.pack.link, 0, 0, 0, 0, -1, 0]), points = [...touch, ...corners];
    const spots = Float64Array.from(points.flat()), cLink = Int32Array.from(points, c => c[0]);
    const cSensor = Int32Array.from(points, c => c[5]), cLethal = Int32Array.from(points, c => c[6]);
    let touching = C; // how many of the points are in use
    const bump = Float64Array.from(pairs.flat()), B = pairs.length;
    const totalMass = mass.reduce((a, m) => a + m, 0), weight = totalMass * 9.81;
    const footLinks = [...new Set(cfg.sensors.map(s => s.link))];

    // state: the root floats freely, every other link is one hinge angle
    const base = new Float64Array(3), quat = new Float64Array(4);
    const q = new Float64Array(N), qd = new Float64Array(N), target = new Float64Array(N);
    const vel = new Float64Array(6 * N); // spin, then the speed of the link's point at the root's centre
    // per link, along the world axes and relative to the root's centre
    const rot = new Float64Array(9 * N), pos = new Float64Array(3 * N), mid = new Float64Array(3 * N);
    const S = new Float64Array(6 * N), bias = new Float64Array(6 * N), acc = new Float64Array(6 * N);
    const ROOM = 144; // obstacles at most; the loose ones have their inertia and forces behind those of the links
    const I = new Float64Array(36 * (N + ROOM)), P = new Float64Array(6 * (N + ROOM)), U = new Float64Array(6 * N);
    const D = new Float64Array(N), u = new Float64Array(N), soft = new Float64Array(N);
    const wanted = new Float64Array(N), torque = new Float64Array(N);
    const force = new Float64Array(C + 8), load = new Float64Array(NS), row = new Float64Array(6), L = new Float64Array(36);
    const ends = new Float64Array(12);
    let slip = 0; // metres the feet slid under load, weighted by the load
    const pushes = Array.from({ length: 8 }, () => ({ left: 0, link: 0, at: new Float64Array(3), f: new Float64Array(3) }));
    // strength scales the muscles, cargo is kg on the back, wind N sideways, sag the delay of the senses in s
    const env = { gravity: cfg.gravity, friction: cfg.friction, strength: 1, cargo: 0, wind: 0, clutter: 0, tall: 1, stairs: 0, sag: 0, terrain: 0, autoGetUp: false, getUp: false, startFlip: false, learning: false,
                  pushGap: cfg.pushGap, spikeCost: cfg.spikeCost, pushes: 0, assist: 0, numb: false,
                  tilt: 0, nx: 0, ny: 1, level: 0, speed: 0, turn: 0, flip: 0, jumpHold: false, jump: 0, eyes: true };

    function pose() {
      const x = quat[0], y = quat[1], z = quat[2], w = quat[3];
      rot[0] = 1 - 2 * (y * y + z * z); rot[1] = 2 * (x * y - w * z); rot[2] = 2 * (x * z + w * y);
      rot[3] = 2 * (x * y + w * z); rot[4] = 1 - 2 * (x * x + z * z); rot[5] = 2 * (y * z - w * x);
      rot[6] = 2 * (x * z - w * y); rot[7] = 2 * (y * z + w * x); rot[8] = 1 - 2 * (x * x + y * y);
      for (let i = 1; i < N; i++) {
        const p = parent[i], a = 9 * i, b = 9 * p, k = 3 * i;
        const c = cos(q[i]), s = sign[i] * sin(q[i]);
        const still = axis[i], j1 = (still + 1) % 3, j2 = (still + 2) % 3; // columns j1 and j2 turn
        for (let r = 0; r < 9; r += 3) {
          const one = rot[b + r + j1], two = rot[b + r + j2];
          rot[a + r + still] = rot[b + r + still];
          rot[a + r + j1] = c * one + s * two;
          rot[a + r + j2] = c * two - s * one;
        }
        for (let r = 0; r < 3; r++) {
          const m = b + 3 * r;
          pos[k + r] = pos[3 * p + r] + rot[m] * off[k] + rot[m + 1] * off[k + 1] + rot[m + 2] * off[k + 2];
        }
      }
      for (let i = 0; i < N; i++) {
        const k = 3 * i;
        for (let r = 0; r < 3; r++) {
          const m = 9 * i + 3 * r;
          mid[k + r] = pos[k + r] + rot[m] * com[k] + rot[m + 1] * com[k + 1] + rot[m + 2] * com[k + 2];
        }
      }
    }

    // I += k * row * row, P -= f * row for link i, where row is a unit force along (x, y, z) at r.
    function addForce(i, rx, ry, rz, x, y, z, k, f) {
      row[0] = ry * z - rz * y; row[1] = rz * x - rx * z; row[2] = rx * y - ry * x;
      row[3] = x; row[4] = y; row[5] = z;
      const m = 36 * i, p = 6 * i;
      for (let a = 0; a < 6; a++) {
        P[p + a] -= f * row[a];
        const ka = k * row[a];
        if (ka !== 0) for (let b = 0; b < 6; b++) I[m + 6 * a + b] += ka * row[b];
      }
    }

    // The hand of the visitor: a damped spring from one point of a link or a crate to a point of the world.
    // It pulls with at most hand.most times the weight, and the brain does not know about it.
    const hand = { on: false, link: 0, crate: -1, at: new Float64Array(3), to: new Float64Array(3), quick: 13, damp: 1.6, most: 2.5 };
    const pull = new Float64Array(3);
    function grip(h) {
      const { crate, at, to } = hand, own = crate < 0, R = own ? rot : obs.rot, w = 9 * (own ? hand.link : crate);
      const where = own ? pos : obs.pos, k = 3 * (own ? hand.link : crate), v = own ? vel : obs.vel, a = 6 * (own ? hand.link : crate);
      const M = own ? totalMass + cargo : obs.mass[crate], i = own ? hand.link : N + crate;
      const rx = R[w] * at[0] + R[w + 1] * at[1] + R[w + 2] * at[2], ry = R[w + 3] * at[0] + R[w + 4] * at[1] + R[w + 5] * at[2];
      const rz = R[w + 6] * at[0] + R[w + 7] * at[1] + R[w + 8] * at[2];
      const x = rx + (own ? where[k] : 0), y = ry + (own ? where[k + 1] : 0), z = rz + (own ? where[k + 2] : 0); // about the origin of the forces
      const from = own ? base : obs.pos, b = own ? 0 : k, stiff = M * hand.quick * hand.quick, drag = hand.damp * M * hand.quick;
      pull[0] = stiff * (to[0] - from[b] - x) - (drag + h * stiff) * (v[a + 3] + v[a + 1] * z - v[a + 2] * y);
      pull[1] = stiff * (to[1] - from[b + 1] - y) - (drag + h * stiff) * (v[a + 4] + v[a + 2] * x - v[a] * z);
      pull[2] = stiff * (to[2] - from[b + 2] - z) - (drag + h * stiff) * (v[a + 5] + v[a] * y - v[a + 1] * x);
      const most = hand.most * M * max(env.gravity, 9.81), size = sqrt(pull[0] ** 2 + pull[1] ** 2 + pull[2] ** 2), part = size > most ? most / size : 1;
      const give = part * h * (drag + h * stiff);
      addForce(i, x, y, z, 1, 0, 0, give, part * pull[0]);
      addForce(i, x, y, z, 0, 1, 0, give, part * pull[1]);
      addForce(i, x, y, z, 0, 0, 1, give, part * pull[2]);
      if (!own) obs.rest[crate] = 0;
    }
    // Take hold of a link, or of a crate, at a point of the world. Without a point the hand opens.
    function grab(link, point, crate = -1) {
      if (hand.on && hand.crate < 0 && own.byOrder && !life.fell) life.facing = atan2(rot[6], rot[0]); // it goes on in the direction it looks now
      hand.on = !!point && (crate < 0 || (crate < obs.n && obs.mass[crate] > 0));
      if (!hand.on) return;
      const mine = crate < 0, R = mine ? rot : obs.rot, w = 9 * (mine ? link : crate), k = 3 * (mine ? link : crate);
      const [x, y, z] = [0, 1, 2].map(r => point[r] - (mine ? base[r] + pos[k + r] : obs.pos[k + r]));
      for (let r = 0; r < 3; r++) hand.at[r] = R[w + r] * x + R[w + 3 + r] * y + R[w + 6 + r] * z;
      hand.to.set(point);
      hand.link = link;
      hand.crate = crate;
      if (mine) kicked.length = 0; // a kick that is not over yet does not count: it has help
    }
    const inHand = () => hand.on && hand.crate < 0;

    const generated = makeGround();
    let land = null, given = null; // the numbers of the generated map that this life is on, or null; and as they were given
    const wait = new Float64Array(C + 8); // steps for which a touch point is too high above a map to reach it
    /* Endless generated ground. One formula for all maps; a map is a row of numbers (see groundOf) and a seed.
       In plain arithmetic, so that every copy of it gives the same metres: whole numbers wrap at 32 bits.
       Everything is 0 at the origin, where the body starts on a small level spot. */
    function makeGround() {
      const { floor, sqrt, min, max, imul } = Math;
      let n = 0, nu = 0, nv = 0; // the last noise and its slopes
      const mix = h => { // 32 bits in, 32 well mixed bits out
        h = imul(h ^ (h >>> 15), 0x2c1b3c6d);
        h = imul(h ^ (h >>> 12), 0x297a2d39);
        return h ^ (h >>> 15);
      };
      const corner = (seed, i, j) => mix(seed + imul(i, 0x9e3779b1) + imul(j, 0x85ebca77) | 0);
      const fade = t => t * t * t * (t * (t * 6 - 15) + 10), fade1 = t => 30 * t * t * (t - 1) * (t - 1);
      // Gradient noise: 0 at whole numbers, seldom beyond 0.6. The two halves of a hash are the slopes at a corner.
      function noise(seed, u, v) {
        const i = floor(u), j = floor(v), x = u - i, y = v - j;
        const a = corner(seed, i, j), b = corner(seed, i + 1, j), c = corner(seed, i, j + 1), d = corner(seed, i + 1, j + 1);
        const ax = (a & 65535) / 32768 - 1, ay = (a >>> 16) / 32768 - 1, bx = (b & 65535) / 32768 - 1, by = (b >>> 16) / 32768 - 1;
        const cx = (c & 65535) / 32768 - 1, cy = (c >>> 16) / 32768 - 1, dx = (d & 65535) / 32768 - 1, dy = (d >>> 16) / 32768 - 1;
        const A = ax * x + ay * y, B = bx * (x - 1) + by * y - A, C = cx * x + cy * (y - 1) - A, D = dx * (x - 1) + dy * (y - 1) - A - B - C;
        const s = fade(x), t = fade(y);
        n = A + s * B + t * C + s * t * D;
        nu = ax + s * (bx - ax) + t * (cx - ax) + s * t * (ax - bx - cx + dx) + fade1(x) * (B + t * D);
        nv = ay + s * (by - ay) + t * (cy - ay) + s * t * (ay - by - cy + dy) + fade1(y) * (C + s * D);
      }
      const slope = new Float64Array(2); // along x and z, as of the last call
      function height(m, x, z) {
        const S = m.seed;
        // the level spot: everything grows from 1 m to 5 m away from the origin
        const r = sqrt(x * x + z * z), q = min(max((r - 1) / 4, 0), 1), up = fade(q), upr = r > 1 ? fade1(q) / 4 / r : 0;
        const upx = upr * x, upz = upr * z;
        // the way: a winding line, kept clear widely (w) of ridges and ledges and narrowly (k) of all that is small
        let w = 1, wx = 0, wz = 0, k = 1, kx = 0, kz = 0;
        if (m.way > 0) {
          const u = x * m.wayF, i = floor(u), t = u - i, a = (corner(S + 7, i, 0) & 65535) / 32768 - 1, b = (corner(S + 7, i + 1, 0) & 65535) / 32768 - 1;
          const s = fade(t), off = z - m.wayA * (a * t + s * (b * (t - 1) - a * t));
          const offx = -m.wayA * m.wayF * (a + s * (b - a) + fade1(t) * (b * (t - 1) - a * t));
          let e = off / m.wayW, g = 1 - e * e;
          if (g > 0) { w = 1 - m.way * g * g; wz = m.way * 4 * g * e / m.wayW; wx = wz * offx; }
          e = off / m.wayK; g = 1 - e * e;
          if (g > 0) { k = 1 - m.way * g * g; kz = m.way * 4 * g * e / m.wayK; kx = kz * offx; }
        }
        // the climb along x, which begins softly, and the large shapes
        const far = max((x < 0 ? -x : x) - 1, 0), side = x < 0 ? -1 : 1;
        let y = m.climb * side * (far < 2 ? far * far / 4 : far - 1), dx = m.climb * (far < 2 ? far / 2 : 1), dz = 0, h = 0, hx = 0, hz = 0;
        noise(S + 1, (0.8 * x + 0.6 * z) * m.f1, (0.8 * z - 0.6 * x) * m.f1);
        h = m.a1 * n;
        hx = m.a1 * m.f1 * (0.8 * nu - 0.6 * nv);
        hz = m.a1 * m.f1 * (0.6 * nu + 0.8 * nv);
        noise(S + 2, (0.28 * x + 0.96 * z) * m.f2, (0.28 * z - 0.96 * x) * m.f2);
        if (m.edge > 0) { // as ridges, with their edge where the noise is 0
          const s = sqrt(n * n + m.edge * m.edge), g = -m.a2 * m.f2 * n / s;
          h += m.a2 * (m.edge - s);
          hx += g * (0.28 * nu - 0.96 * nv);
          hz += g * (0.96 * nu + 0.28 * nv);
        } else {
          h += m.a2 * n;
          hx += m.a2 * m.f2 * (0.28 * nu - 0.96 * nv);
          hz += m.a2 * m.f2 * (0.96 * nu + 0.28 * nv);
        }
        y += up * w * h;
        dx += up * w * hx + (upx * w + up * wx) * h;
        dz += up * w * hz + (upz * w + up * wz) * h;
        if (m.ledge > 0) { // ledges: of each m.ledgeH of height, most is climbed in a steep face
          const u = y / m.ledgeH, t = u - floor(u), s = min(max((t - 0.5) * m.face + 0.5, 0), 1), more = m.ledge * m.ledgeH * (fade(s) - t);
          const g = 1 + up * w * m.ledge * (m.face * fade1(s) - 1);
          dx = dx * g + (upx * w + up * wx) * more;
          dz = dz * g + (upz * w + up * wz) * more;
          y += up * w * more;
        }
        // what is small: two sizes of bumps, ditches along the lines where a noise is 0, and rocks
        noise(S + 3, (0.96 * x + 0.28 * z) * m.f3, (0.96 * z - 0.28 * x) * m.f3);
        h = m.a3 * n;
        hx = m.a3 * m.f3 * (0.96 * nu - 0.28 * nv);
        hz = m.a3 * m.f3 * (0.28 * nu + 0.96 * nv);
        noise(S + 4, (0.6 * x + 0.8 * z) * m.f4, (0.6 * z - 0.8 * x) * m.f4);
        h += m.a4 * n;
        hx += m.a4 * m.f4 * (0.6 * nu - 0.8 * nv);
        hz += m.a4 * m.f4 * (0.8 * nu + 0.6 * nv);
        if (m.ditch > 0) {
          noise(S + 5, x * m.f5 + 0.5, z * m.f5 + 0.5);
          const e = n / m.ditchW, g = 1 - e * e;
          if (g > 0) {
            const s = 4 * m.ditch * g * e / m.ditchW * m.f5;
            h -= m.ditch * g * g;
            hx += s * nu;
            hz += s * nv;
          }
        }
        if (m.rocks > 0) { // at most one in each cell, nowhere across its border
          const u = x * m.f6, v = z * m.f6, i = floor(u), j = floor(v), c = corner(S + 6, i, j);
          if ((c & 255) < m.rocks) {
            const R = 0.12 + (c >>> 8 & 255) / 1024, room = 1 - 2 * R; // 0.12 to 0.37 of a cell
            const a = u - i - R - room * (c >>> 16 & 255) / 256, b = v - j - R - room * (c >>> 24) / 256, g = 1 - (a * a + b * b) / (R * R);
            if (g > 0) {
              const H = m.rockH * R * (0.5 + (c >>> 4 & 15) / 16), s = -4 * H * g / (R * R) * m.f6;
              h += H * g * g;
              hx += s * a;
              hz += s * b;
            }
          }
        }
        slope[0] = dx + up * k * hx + (upx * k + up * kx) * h;
        slope[1] = dz + up * k * hz + (upz * k + up * kz) * h;
        return y + up * k * h;
      }
      return { height, slope };
    }

    // Bumps: a few sine waves whose phases come from the life's seed. The start is flat.
    const hills = [[1.9, 0.6], [-0.8, 2.3], [3.1, -1.7], [0.9, 3.4], [4.3, 2.2]], phases = new Float64Array(hills.length);
    const slope = new Float64Array(2); // of the bumps, along x and z, as of the last call
    function bumps(x, z) {
      if (land) {
        const y = generated.height(land, x, z);
        slope.set(generated.slope);
        return y;
      }
      slope[0] = slope[1] = 0;
      const far = sqrt(x * x + z * z), rise = min(max((far - 1) / 3, 0), 1);
      if (rise === 0 || !(env.terrain > 0)) return 0;
      const size = env.terrain * cfg.terrainHeight * 0.65;
      let sum = 0;
      for (let n = 0; n < hills.length; n++) {
        const a = hills[n][0], b = hills[n][1], at = a * x + b * z + phases[n];
        sum += sin(at);
        slope[0] += a * cos(at);
        slope[1] += b * cos(at);
      }
      const more = rise < 1 ? size * sum / (3 * far) : 0;
      slope[0] = slope[0] * size * rise + more * x;
      slope[1] = slope[1] * size * rise + more * z;
      return size * rise * sum;
    }
    const heightAt = (x, z) => (env.level - x * env.nx) / env.ny + bumps(x, z);

    // How high the root is above the ground; on a map above the ground below it or below the feet, whichever
    // is lower, so that standing beside a steep step is not lying on it.
    function high() {
      if (!land) return base[0] * env.nx + base[1] * env.ny - env.level - bumps(base[0], base[2]);
      let feet = 0;
      for (let n = 0; n < footLinks.length; n++) feet += heightAt(base[0] + mid[3 * footLinks[n]], base[2] + mid[3 * footLinks[n] + 2]);
      return base[1] - min(heightAt(base[0], base[2]), feet / footLinks.length);
    }

    // The contact of a touch point, a ball around (x, y, z) from the root, with a map: along the normal of the
    // ground below its middle. Points high above the ground are looked at again only when they could be there.
    function rugged(c, i, x, y, z, r, h) {
      if (wait[c] > 0) return void wait[c]--;
      const up = base[1] + y - heightAt(base[0] + x, base[2] + z);
      if (up > r + 60 * h) return void (wait[c] = min((up - r) / (60 * h), 40) - 1);
      const dx = slope[0] - env.nx / env.ny, dz = slope[1], n = 1 / sqrt(1 + dx * dx + dz * dz), depth = r - up * n;
      if (depth > 0) meet(c, i, x + r * dx * n, y - r * n, z + r * dz * n, -dx * n, n, -dz * n, depth, h);
    }

    // The floor contact of one touch point on bumpy ground, where the normal differs from place to place.
    function bumpy(c, i, x, y, z, h) {
      const gx = base[0] + x, gz = base[2] + z, up = bumps(gx, gz);
      const dx = slope[0] - env.nx / env.ny, dz = slope[1], n = 1 / sqrt(1 + dx * dx + dz * dz);
      const nx = -dx * n, ny = n, nz = -dz * n;
      const depth = ((env.level - gx * env.nx) / env.ny + up - base[1] - y) * ny;
      if (depth > 0) meet(c, i, x, y, z, nx, ny, nz, depth, h);
    }
    // A touch point of link i, at (x, y, z) from the root, is in the ground, whose normal is n.
    function meet(c, i, x, y, z, nx, ny, nz, depth, h) {
      const a = 6 * i;
      const vx = vel[a + 3] + vel[a + 1] * z - vel[a + 2] * y;
      const vy = vel[a + 4] + vel[a + 2] * x - vel[a] * z;
      const vz = vel[a + 5] + vel[a] * y - vel[a + 1] * x;
      const vn = vx * nx + vy * ny + vz * nz, f = cfg.floorK * (depth - h * vn) - cfg.floorC * vn;
      if (f <= 0) return;
      const m = 1 / sqrt(nx * nx + ny * ny), tx = ny * m, ty = -nx * m; // tangents: t in the x-y plane, s = n x t
      const sx = -nz * ty, sy = nz * tx, sz = nx * ty - ny * tx;
      const vt = vx * tx + vy * ty, vs = vx * sx + vy * sy + vz * sz, fast = sqrt(vt * vt + vs * vs);
      const grip = min(cfg.floorGrip, env.friction * f / max(fast, 1e-9));
      touched(c, f, fast, h);
      addForce(i, x, y, z, nx, ny, nz, h * (cfg.floorC + h * cfg.floorK), f);
      addForce(i, x, y, z, tx, ty, 0, h * grip, -grip * vt);
      addForce(i, x, y, z, sx, sy, sz, h * grip, -grip * vs);
    }
    function touched(c, f, fast, h) {
      force[c] = f;
      if (cSensor[c] < 0) return;
      load[cSensor[c]] += f / weight;
      slip += h * f / weight * fast;
    }

    // A pack on the back: a box with its own mass, inertia and contact, one rigid piece with the trunk.
    let cargo = 0;
    const pack = { at: [0, 0, 0], half: [0, 0, 0] };
    const plain = { mass: mass.slice(), com: com.slice(), inertia: inertia.slice() };
    function setCargo(kg) {
      if (kg === cargo) return;
      cargo = kg;
      touching = kg > 0 ? C + 8 : C;
      const { link: i, shape, grow } = cfg.pack, volume = kg / cfg.packDensity;
      const scale = Math.cbrt(volume / (shape[0] * shape[1] * shape[2]));
      const { half, at } = pack, m0 = plain.mass[i], m = m0 + kg, own = [0, 1, 2].map(r => plain.com[3 * i + r]);
      shape.forEach((v, r) => { half[r] = v * scale / 2; });
      half.forEach((v, r) => { at[r] = cfg.pack.at[r] + grow[r] * v; });
      for (let c = 0; c < 8; c++) {
        half.forEach((v, r) => { spots[7 * (C + c) + 1 + r] = at[r] + (c >> r & 1 ? v : -v); });
      }
      mass[i] = m;
      const now = own.map((v, r) => (m0 * v + kg * at[r]) / m), k = kg * m0 / m, d = at.map((v, r) => v - own[r]);
      now.forEach((v, r) => { com[3 * i + r] = v; });
      [k * (d[1] * d[1] + d[2] * d[2]), k * (d[0] * d[0] + d[2] * d[2]), k * (d[0] * d[0] + d[1] * d[1]),
       -k * d[0] * d[1], -k * d[0] * d[2], -k * d[1] * d[2]].forEach((v, r) => { inertia[6 * i + r] = plain.inertia[6 * i + r] + v; });
      const [x, y, z] = half.map(v => v * v * kg / 3);
      inertia[6 * i] += y + z; inertia[6 * i + 1] += x + z; inertia[6 * i + 2] += x + y;
      if (kg === 0) for (let r = 0; r < 6; r++) inertia[6 * i + r] = plain.inertia[6 * i + r];
      if (kg === 0) for (let r = 0; r < 3; r++) com[3 * i + r] = plain.com[3 * i + r];
    }

    // The world around the body, in the terms of WORLD below.
    // A map without a seed of its own is another one in every life.
    function setLand(ground = null, seed = 0) {
      const mine = ground ? ground.seed ?? seed | 0 : 0;
      if (ground === given && (!land || land.seed === mine)) return;
      given = ground;
      land = ground && { ...ground, seed: mine };
      wait.fill(0);
    }
    function setWorld(w, seed) {
      setLand(w.ground, seed);
      env.gravity = w.gravity;
      env.friction = cfg.friction * w.friction;
      env.wind = w.wind;
      env.strength = w.strength;
      env.sag = w.sag;
      env.terrain = w.terrain;
      env.clutter = w.obstacles;
      env.tall = w.tall ?? 1;
      env.stairs = w.stairs ?? 0;
      setCargo(w.cargo);
    }

    /* obstacles: fixed logs, steps and stones, and loose crates */
    const SPHERE = 0, CAPSULE = 1, BOX = 2;
    const obs = {
      n: 0, change: 0, kind: new Array(ROOM).fill(""), shape: new Int32Array(ROOM), strewn: new Uint8Array(ROOM), yaw: new Float64Array(ROOM),
      size: new Float64Array(3 * ROOM), pos: new Float64Array(3 * ROOM), quat: new Float64Array(4 * ROOM), rot: new Float64Array(9 * ROOM),
      bound: new Float64Array(ROOM), mass: new Float64Array(ROOM), vel: new Float64Array(6 * ROOM), rest: new Float64Array(ROOM), hit: new Uint8Array(ROOM),
    };
    const feelers = Float64Array.from(cfg.feelers.flat()), F = cfg.feelers.length, RESTING = 0.5;
    const felt = new Float64Array(3 * (F + 8)), knock = new Float64Array(C + 8); // knock: force of obstacles per touch point
    const gap = new Float64Array(4); // result of a test: normal away from the obstacle, and depth
    let knocked = false;

    // How deep a ball around a point of the world is inside obstacle o.
    function inside(o, wx, wy, wz, r) {
      const a = 3 * o, w = 9 * o, R = obs.rot, size = obs.size;
      const dx = wx - obs.pos[a], dy = wy - obs.pos[a + 1], dz = wz - obs.pos[a + 2];
      const reach = obs.bound[o] + r;
      if (dx * dx + dy * dy + dz * dz > reach * reach) return false;
      const x = R[w] * dx + R[w + 3] * dy + R[w + 6] * dz, y = R[w + 1] * dx + R[w + 4] * dy + R[w + 7] * dz;
      const z = R[w + 2] * dx + R[w + 5] * dy + R[w + 8] * dz;
      if (obs.shape[o] === BOX) {
        if (!inBox(x, y, z, r, size[a], size[a + 1], size[a + 2])) return false;
      } else {
        const ny = obs.shape[o] === CAPSULE ? y - min(max(y, -size[a + 1]), size[a + 1]) : y;
        const far = sqrt(x * x + ny * ny + z * z) || 1e-9;
        gap[3] = size[a] + r - far;
        if (gap[3] <= 0) return false;
        gap[0] = x / far; gap[1] = ny / far; gap[2] = z / far;
      }
      turnGap(R, w);
      return true;
    }

    // A ball around a point in the frame of a box: the way out and the depth, in gap.
    function inBox(x, y, z, r, hx, hy, hz) {
      const ox = abs(x) - hx, oy = abs(y) - hy, oz = abs(z) - hz;
      if (ox <= 0 && oy <= 0 && oz <= 0) { // a point inside leaves through the nearest face
        gap[0] = gap[1] = gap[2] = 0;
        if (ox >= oy && ox >= oz) { gap[0] = x > 0 ? 1 : -1; gap[3] = r - ox; }
        else if (oy >= oz) { gap[1] = y > 0 ? 1 : -1; gap[3] = r - oy; }
        else { gap[2] = z > 0 ? 1 : -1; gap[3] = r - oz; }
        return true;
      }
      const nx = x - min(max(x, -hx), hx), ny = y - min(max(y, -hy), hy), nz = z - min(max(z, -hz), hz);
      const far = sqrt(nx * nx + ny * ny + nz * nz);
      gap[3] = r - far;
      if (gap[3] <= 0) return false;
      gap[0] = nx / far; gap[1] = ny / far; gap[2] = nz / far;
      return true;
    }
    function turnGap(R, w) { // from the frame of a box to the world
      const x = gap[0], y = gap[1], z = gap[2];
      gap[0] = R[w] * x + R[w + 1] * y + R[w + 2] * z;
      gap[1] = R[w + 3] * x + R[w + 4] * y + R[w + 5] * z;
      gap[2] = R[w + 6] * x + R[w + 7] * y + R[w + 8] * z;
    }

    // The arms push against the pack, and the pack with the trunk against the arms.
    const { armPoints } = cfg;
    function packMeetsArms(h) {
      const j = cfg.pack.link, w = 9 * j, k = 3 * j, { at, half } = pack;
      for (let n = 0; n < armPoints.length; n++) {
        const c = 6 * armPoints[n], i = feelers[c], a = 9 * i, b = 3 * i, r = feelers[c + 4];
        const cx = feelers[c + 1], cy = feelers[c + 2], cz = feelers[c + 3];
        let x = pos[b] + rot[a] * cx + rot[a + 1] * cy + rot[a + 2] * cz;
        let y = pos[b + 1] + rot[a + 3] * cx + rot[a + 4] * cy + rot[a + 5] * cz;
        let z = pos[b + 2] + rot[a + 6] * cx + rot[a + 7] * cy + rot[a + 8] * cz;
        const dx = x - pos[k], dy = y - pos[k + 1], dz = z - pos[k + 2];
        if (!inBox(rot[w] * dx + rot[w + 3] * dy + rot[w + 6] * dz - at[0], rot[w + 1] * dx + rot[w + 4] * dy + rot[w + 7] * dz - at[1],
                   rot[w + 2] * dx + rot[w + 5] * dy + rot[w + 8] * dz - at[2], r, half[0], half[1], half[2])) continue;
        turnGap(rot, w);
        const nx = gap[0], ny = gap[1], nz = gap[2], p = 6 * i, q6 = 6 * j;
        x -= nx * r; y -= ny * r; z -= nz * r;
        const ox = vel[p] - vel[q6], oy = vel[p + 1] - vel[q6 + 1], oz = vel[p + 2] - vel[q6 + 2];
        const vn = nx * (vel[p + 3] - vel[q6 + 3] + oy * z - oz * y) + ny * (vel[p + 4] - vel[q6 + 4] + oz * x - ox * z)
          + nz * (vel[p + 5] - vel[q6 + 5] + ox * y - oy * x);
        // a pack put on over an arm slides it out gently instead of shooting it away
        const f = cfg.bumpK * (min(gap[3], 0.02) - h * vn) - cfg.bumpC * vn, s = h * (cfg.bumpC + h * cfg.bumpK);
        if (f <= 0) continue;
        addForce(i, x, y, z, nx, ny, nz, s, f);
        addForce(j, x, y, z, -nx, -ny, -nz, s, f);
      }
    }

    // Contact between something at a point of the world and what it stands on or runs into. i and o are
    // a link (below N) or an obstacle (N + its number), o -1 the ground; the normal in gap points to i.
    function press(i, wx, wy, wz, o, h) {
      const nx = gap[0], ny = gap[1], nz = gap[2];
      let vx, vy, vz, x, y, z, ox = 0, oy = 0, oz = 0;
      if (i < N) {
        const a = 6 * i;
        x = wx - base[0]; y = wy - base[1]; z = wz - base[2];
        vx = vel[a + 3] + vel[a + 1] * z - vel[a + 2] * y;
        vy = vel[a + 4] + vel[a + 2] * x - vel[a] * z;
        vz = vel[a + 5] + vel[a] * y - vel[a + 1] * x;
      } else {
        const a = 3 * (i - N), b = 2 * a, v = obs.vel;
        x = wx - obs.pos[a]; y = wy - obs.pos[a + 1]; z = wz - obs.pos[a + 2];
        vx = v[b + 3] + v[b + 1] * z - v[b + 2] * y;
        vy = v[b + 4] + v[b + 2] * x - v[b] * z;
        vz = v[b + 5] + v[b] * y - v[b + 1] * x;
      }
      const loose = o >= N && obs.mass[o - N] > 0;
      if (loose) {
        const a = 3 * (o - N), b = 2 * a, v = obs.vel;
        ox = wx - obs.pos[a]; oy = wy - obs.pos[a + 1]; oz = wz - obs.pos[a + 2];
        vx -= v[b + 3] + v[b + 1] * oz - v[b + 2] * oy;
        vy -= v[b + 4] + v[b + 2] * ox - v[b] * oz;
        vz -= v[b + 5] + v[b] * oy - v[b + 1] * ox;
      }
      const vn = vx * nx + vy * ny + vz * nz, f = cfg.floorK * (gap[3] - h * vn) - cfg.floorC * vn;
      if (f <= 0) return 0;
      // one tangent across the normal and the steepest world axis, the other across both
      let tx, ty, tz;
      if (abs(nz) < 0.7) { const m = 1 / sqrt(nx * nx + ny * ny); tx = ny * m; ty = -nx * m; tz = 0; }
      else { const m = 1 / sqrt(ny * ny + nz * nz); tx = 0; ty = nz * m; tz = -ny * m; }
      const sx = ny * tz - nz * ty, sy = nz * tx - nx * tz, sz = nx * ty - ny * tx;
      const vt = vx * tx + vy * ty + vz * tz, vs = vx * sx + vy * sy + vz * sz;
      const grip = min(cfg.floorGrip, env.friction * f / max(sqrt(vt * vt + vs * vs), 1e-9)), stiff = h * (cfg.floorC + h * cfg.floorK);
      addForce(i, x, y, z, nx, ny, nz, stiff, f);
      addForce(i, x, y, z, tx, ty, tz, h * grip, -grip * vt);
      addForce(i, x, y, z, sx, sy, sz, h * grip, -grip * vs);
      if (loose) {
        obs.hit[o - N] = 1;
        addForce(o, ox, oy, oz, nx, ny, nz, stiff, -f);
        addForce(o, ox, oy, oz, tx, ty, tz, h * grip, grip * vt);
        addForce(o, ox, oy, oz, sx, sy, sz, h * grip, grip * vs);
      }
      return f;
    }

    // Weight, inertia and turning of a crate, about its centre.
    function weighCrate(o) {
      const m = 36 * (N + o), p = 6 * (N + o), a = 3 * o, w = 9 * o, M = obs.mass[o], R = obs.rot, v = obs.vel;
      for (let n = m; n < m + 36; n++) I[n] = 0;
      const x = obs.size[a] ** 2, y = obs.size[a + 1] ** 2, z = obs.size[a + 2] ** 2, i0 = M * (y + z) / 3, i1 = M * (x + z) / 3, i2 = M * (x + y) / 3;
      for (let r = 0; r < 3; r++) {
        for (let c = 0; c < 3; c++) {
          const j = w + 3 * r, k = w + 3 * c;
          I[m + 6 * r + c] = R[j] * R[k] * i0 + R[j + 1] * R[k + 1] * i1 + R[j + 2] * R[k + 2] * i2;
        }
        I[m + 7 * (3 + r)] = M;
      }
      const b = 6 * o, ox = v[b], oy = v[b + 1], oz = v[b + 2];
      const hx = I[m] * ox + I[m + 1] * oy + I[m + 2] * oz, hy = I[m + 6] * ox + I[m + 7] * oy + I[m + 8] * oz;
      const hz = I[m + 12] * ox + I[m + 13] * oy + I[m + 14] * oz;
      P[p] = oy * hz - oz * hy; P[p + 1] = oz * hx - ox * hz; P[p + 2] = ox * hy - oy * hx;
      P[p + 3] = 0; P[p + 4] = M * env.gravity; P[p + 5] = 0;
      obs.hit[o] = 0;
    }

    // The corners of a crate on the ground and on other obstacles.
    function restCrate(o, h) {
      const a = 3 * o, w = 9 * o, R = obs.rot, { size, pos: at } = obs;
      for (let c = 0; c < 8; c++) {
        const x = c & 1 ? size[a] : -size[a], y = c & 2 ? size[a + 1] : -size[a + 1], z = c & 4 ? size[a + 2] : -size[a + 2];
        const wx = at[a] + R[w] * x + R[w + 1] * y + R[w + 2] * z, wy = at[a + 1] + R[w + 3] * x + R[w + 4] * y + R[w + 5] * z;
        const wz = at[a + 2] + R[w + 6] * x + R[w + 7] * y + R[w + 8] * z, ground = heightAt(wx, wz);
        if (wy < ground) {
          const dx = slope[0] - env.nx / env.ny, dz = slope[1], n = 1 / sqrt(1 + dx * dx + dz * dz);
          gap[0] = -dx * n; gap[1] = n; gap[2] = -dz * n; gap[3] = (ground - wy) * n;
          press(N + o, wx, wy, wz, -1, h);
        }
        for (let other = 0; other < obs.n; other++) {
          if (other === o || abs(at[3 * other] - at[a]) > obs.bound[other] + obs.bound[o]) continue;
          if (inside(other, wx, wy, wz, 0)) press(N + o, wx, wy, wz, N + other, h);
        }
      }
    }

    // All forces of the obstacles in this step. A crate at rest is as good as fixed until something hits it.
    function obstruct(h) {
      if (knocked) knock.fill(0);
      knocked = false;
      let ready = false;
      for (let o = 0; o < obs.n; o++) if (obs.mass[o] > 0) weighCrate(o);
      for (let o = 0; o < obs.n; o++) {
        if (abs(obs.pos[3 * o] - base[0]) > 1.7 + obs.bound[o] || abs(obs.pos[3 * o + 2] - base[2]) > 1.7 + obs.bound[o]) continue;
        const total = F + touching - C;
        if (!ready) {
          for (let c = 0; c < total; c++) {
            const own = c < F, n = own ? 6 * c : 7 * (C + c - F), from = own ? feelers : spots, l = from[n], w = 9 * l, k = 3 * l;
            const x = from[n + 1], y = from[n + 2], z = from[n + 3];
            for (let r = 0; r < 3; r++) {
              felt[3 * c + r] = base[r] + pos[k + r] + rot[w + 3 * r] * x + rot[w + 3 * r + 1] * y + rot[w + 3 * r + 2] * z;
            }
          }
          ready = true;
        }
        for (let c = 0; c < total; c++) {
          const own = c < F, r = own ? feelers[6 * c + 4] : 0, x = felt[3 * c], y = felt[3 * c + 1], z = felt[3 * c + 2];
          if (!inside(o, x, y, z, r)) continue;
          const px = x - gap[0] * r, py = y - gap[1] * r, pz = z - gap[2] * r;
          const f = press(own ? feelers[6 * c] : cfg.pack.link, px, py, pz, N + o, h);
          if (f <= 0) continue;
          if (own && feelers[6 * c + 5] >= 0) load[feelers[6 * c + 5]] += f / weight;
          const shown = own ? (c < C ? c : -1) : C + c - F;
          if (shown >= 0) knock[shown] += f;
          knocked = true;
        }
      }
      for (let o = 0; o < obs.n; o++) {
        if (obs.mass[o] > 0 && (obs.hit[o] || obs.rest[o] < RESTING)) restCrate(o, h);
      }
    }

    // Move the loose crates.
    function moveCrates(h) {
      for (let o = 0; o < obs.n; o++) {
        if (!(obs.mass[o] > 0)) continue;
        if (obs.hit[o] && obs.rest[o] >= RESTING) { obs.rest[o] = 0; restCrate(o, h); }
        if (obs.rest[o] >= RESTING) continue;
        const v = obs.vel, b = 6 * o, a = 3 * o, k = 4 * o, Q = obs.quat;
        solve(36 * (N + o), 6 * (N + o));
        let fast = 0;
        for (let r = 0; r < 6; r++) {
          v[b + r] += h * answer[r];
          fast += v[b + r] * v[b + r];
        }
        for (let r = 0; r < 3; r++) obs.pos[a + r] += h * v[b + 3 + r];
        const x = Q[k], y = Q[k + 1], z = Q[k + 2], w = Q[k + 3], ax = 0.5 * h * v[b], ay = 0.5 * h * v[b + 1], az = 0.5 * h * v[b + 2];
        Q[k] = x + ax * w + ay * z - az * y; Q[k + 1] = y + ay * w + az * x - ax * z;
        Q[k + 2] = z + az * w + ax * y - ay * x; Q[k + 3] = w - ax * x - ay * y - az * z;
        turnObstacle(o);
        obs.rest[o] = fast < 0.002 ? obs.rest[o] + h : 0;
        if (obs.rest[o] >= RESTING) for (let r = 0; r < 6; r++) v[b + r] = 0;
      }
    }

    // Cholesky solve of I * answer = -P for one crate.
    const answer = new Float64Array(6), L2 = new Float64Array(36);
    function solve(m, p) {
      for (let r = 0; r < 6; r++) {
        for (let b = 0; b <= r; b++) {
          let s = I[m + 6 * r + b];
          for (let n = 0; n < b; n++) s -= L2[6 * r + n] * L2[6 * b + n];
          L2[6 * r + b] = b === r ? 1 / sqrt(s) : s * L2[7 * b];
        }
      }
      for (let r = 0; r < 6; r++) {
        let s = -P[p + r];
        for (let n = 0; n < r; n++) s -= L2[6 * r + n] * answer[n];
        answer[r] = s * L2[7 * r];
      }
      for (let r = 5; r >= 0; r--) {
        let s = answer[r];
        for (let n = r + 1; n < 6; n++) s -= L2[6 * n + r] * answer[n];
        answer[r] = s * L2[7 * r];
      }
    }

    // Normalise an obstacle's quaternion and write its rotation matrix.
    function turnObstacle(o) {
      const k = 4 * o, w9 = 9 * o, Q = obs.quat, R = obs.rot;
      const n = 1 / sqrt(Q[k] * Q[k] + Q[k + 1] * Q[k + 1] + Q[k + 2] * Q[k + 2] + Q[k + 3] * Q[k + 3]);
      const x = Q[k] *= n, y = Q[k + 1] *= n, z = Q[k + 2] *= n, w = Q[k + 3] *= n;
      R[w9] = 1 - 2 * (y * y + z * z); R[w9 + 1] = 2 * (x * y - w * z); R[w9 + 2] = 2 * (x * z + w * y);
      R[w9 + 3] = 2 * (x * y + w * z); R[w9 + 4] = 1 - 2 * (x * x + z * z); R[w9 + 5] = 2 * (y * z - w * x);
      R[w9 + 6] = 2 * (x * z - w * y); R[w9 + 7] = 2 * (y * z + w * x); R[w9 + 8] = 1 - 2 * (x * x + y * y);
    }

    const mixed = (...values) => { // a number in 0..1 from some whole numbers
      let h = 0x811c9dc5;
      for (const v of values) {
        h = imul(h ^ v, 0xcc9e2d51);
        h = imul(h ^ (h >>> 15), 0x85ebca6b);
        h ^= h >>> 13;
      }
      return (h >>> 0) / 4294967296;
    };

    // Put down an obstacle at (x, z); key gives its size and turn unless a size is given. Returns its number, or -1.
    const KINDS = ["log", "step", "stone", "crate"];
    function addObstacle(kind, x, z, key, size, strewn = false, yaw = null) {
      const o = obs.n, type = KINDS.indexOf(kind), u = n => mixed(key, type, n);
      if (type < 0) throw new Error(`unknown obstacle: ${kind}`);
      if (o >= ROOM) return -1;
      const own = size ? [...size] : (type === 0 ? [0.02 + 0.055 * u(1), 0.5 + 0.3 * u(2)]
        : type === 1 ? [0.2 + 0.2 * u(1), 0.025 + 0.05 * u(2), 0.6 + 0.4 * u(3)]
        : type === 2 ? [(0.04 + 0.11 * u(1)) * (0.7 + 0.5 * u(2))]
        : [0.1 + 0.1 * u(1), 0.1 + 0.1 * u(2), 0.1 + 0.1 * u(3)]).map((v, r) => // env.tall: higher ones, but no wider or longer logs and steps
          (type === 0 && r === 0) || (type === 1 && r === 1) || type === 2 ? v * env.tall : type === 3 ? v * min(env.tall, 1.5) : v);
      const turn = yaw !== null ? yaw : type === 3 ? 2 * Math.PI * u(4) : 0.6 * (u(4) - 0.5), s = sin(turn / 2), c = cos(turn / 2), q2 = Math.SQRT1_2;
      obs.n++;
      obs.change++;
      obs.kind[o] = kind;
      obs.shape[o] = [CAPSULE, BOX, SPHERE, BOX][type];
      obs.strewn[o] = strewn ? 1 : 0;
      obs.yaw[o] = turn;
      obs.size.fill(0, 3 * o, 3 * o + 3);
      obs.size.set(own, 3 * o);
      // a log lies across the way: its long axis, local y, along z, then turned about the vertical
      obs.quat.set(type === 0 ? [c * q2, s * q2, -s * q2, c * q2] : [0, s, 0, c], 4 * o);
      obs.bound[o] = type === 0 ? own[0] + own[1] : type === 2 ? own[0] : Math.hypot(...own);
      obs.mass[o] = type === 3 ? 2 + 8 * min(max((8 * own[0] * own[1] * own[2] - 0.008) / 0.056, 0), 1) : 0;
      turnObstacle(o);
      // how high its middle lies: a stone is partly buried
      obs.rest[o] = 0;
      moveObstacle(o, x, z);
      return o;
    }
    const sit = o => { // height of the middle above the ground
      const a = 3 * o, r = obs.size[a];
      if (obs.kind[o] !== "stone") return obs.shape[o] === CAPSULE ? r : obs.size[a + 1];
      return 0.15 * r;
    };
    function moveObstacle(o, x, z) {
      obs.pos[3 * o] = x;
      obs.pos[3 * o + 1] = heightAt(x, z) + sit(o);
      obs.pos[3 * o + 2] = z;
      obs.vel.fill(0, 6 * o, 6 * o + 6);
      if (obs.mass[o] > 0) { // a crate stands up again
        const k = 4 * o, turn = atan2(obs.rot[9 * o + 2], obs.rot[9 * o]);
        obs.quat[k] = 0; obs.quat[k + 1] = sin(turn / 2); obs.quat[k + 2] = 0; obs.quat[k + 3] = cos(turn / 2);
        turnObstacle(o);
        obs.rest[o] = 0;
        if (land) obs.yaw[o] = turn;
      }
      if (land) lay(o);
    }
    // On a map an obstacle lies as the ground around it does; tall steps stay upright.
    function lay(o) {
      const a = 3 * o, k = 4 * o, Q = obs.quat, x = obs.pos[a], z = obs.pos[a + 2], log = obs.shape[o] === CAPSULE, d = max(0.7 * obs.bound[o], 0.1);
      const s = sin(obs.yaw[o] / 2), c = cos(obs.yaw[o] / 2), half = Math.SQRT1_2;
      const e = heightAt(x + d, z), w = heightAt(x - d, z), f = heightAt(x, z + d), b = heightAt(x, z - d), middle = heightAt(x, z);
      const upright = obs.kind[o] === "step" && obs.size[a + 1] > 0.13;
      const dx = upright ? 0 : (e - w) / (2 * d), dz = upright ? 0 : (f - b) / (2 * d), n = 1 / sqrt(1 + dx * dx + dz * dz);
      // the shortest turn from upright to the normal, after the turn about the vertical (and laying down a log)
      const v = sqrt((1 + n) / 2), qx = -dz * n / (2 * v), qz = dx * n / (2 * v), [px, py, pz, pw] = log ? [c * half, s * half, -s * half, c * half] : [0, s, 0, c];
      Q[k] = v * px + qx * pw - qz * py;
      Q[k + 1] = v * py + qz * px - qx * pz;
      Q[k + 2] = v * pz + qz * pw + qx * py;
      Q[k + 3] = v * pw - qx * px - qz * pz;
      turnObstacle(o);
      const up = sit(o), ground = upright ? middle : (middle + (e + w + f + b) / 4) / 2;
      obs.pos[a] = x - dx * n * up; obs.pos[a + 1] = ground + n * up; obs.pos[a + 2] = z - dz * n * up;
    }
    // After the ground has changed its shape: fixed ones follow it, crates wake up and settle.
    function resettle() {
      for (let o = 0; o < obs.n; o++) {
        const high = heightAt(obs.pos[3 * o], obs.pos[3 * o + 2]) + sit(o), loose = obs.mass[o] > 0;
        obs.rest[o] = 0;
        // far from the body the ground moves a lot in one tick: it takes a crate along instead of throwing it
        if (!loose || obs.pos[3 * o + 1] < high || abs(obs.pos[3 * o] - base[0]) > 3) obs.pos[3 * o + 1] = high;
      }
    }
    function removeObstacle(o) {
      if (!(o >= 0 && o < obs.n)) return;
      if (hand.crate >= o) { if (hand.crate === o) hand.on = false; else hand.crate--; }
      for (let i = o; i < obs.n - 1; i++) {
        obs.kind[i] = obs.kind[i + 1];
        for (const [a, k] of [[obs.shape, 1], [obs.strewn, 1], [obs.yaw, 1], [obs.size, 3], [obs.pos, 3], [obs.quat, 4], [obs.rot, 9], [obs.bound, 1],
                              [obs.mass, 1], [obs.vel, 6], [obs.rest, 1]]) a.copyWithin(k * i, k * (i + 1), k * (i + 2));
      }
      obs.n--;
      obs.change++;
    }

    // Strew obstacles ahead of the body, the same ones for the same seed, in front of those already added.
    function strew(seed) {
      for (let o = obs.n - 1; o >= 0; o--) if (obs.strewn[o]) removeObstacle(o);
      const { most, along, from } = cfg.clutter, count = Math.round(min(max(env.clutter, 0), 4) * most);
      for (let i = 0; i < count; i++) {
        const u = n => mixed(seed | 0, i, n), k = u(1), kind = k < 0.3 ? "log" : k < 0.65 ? "stone" : k < 0.8 ? "step" : "crate";
        const wide = kind === "log" || kind === "step" ? 0.3 : 0.7;
        addObstacle(kind, base[0] + from + (i + 0.7 * u(2)) * along / count, base[2] + wide * (2 * u(3) - 1), imul(seed | 0, 31) + i, null, true);
      }
      if (env.stairs > 0) { // flights across the way, four steps up and three down
        for (let i = 0; i < 21; i++) {
          const n = i % 7, high = env.stairs * (n < 4 ? n + 1 : 7 - n), flight = (Math.floor(i / 7) + 0.4) * along / 3;
          addObstacle("step", base[0] + from + flight + 0.32 * n, base[2], i, [0.16, high / 2, 1], true, 0);
        }
      }
    }
    // The strewn ones that lie far behind come again ahead.
    function carryOn() {
      for (let o = 0; o < obs.n; o++) {
        if (obs.strewn[o] && obs.pos[3 * o] < base[0] - 8) moveObstacle(o, obs.pos[3 * o] + cfg.clutter.along, obs.pos[3 * o + 2]);
      }
    }

    // One spring of the sideways support, on axis n of the root (0..2 torque, 3..5 force).
    function rail(n, gains, x, v, h) {
      const k = gains[0] * env.assist, c = gains[1] * env.assist;
      I[7 * n] += h * (c + h * k);
      P[n] += k * (x + h * v) + c * v;
    }

    // Two capsules, on links that are not neighbours, push each other apart.
    function collide(n, h) {
      const i = bump[n], j = bump[n + 8];
      for (let e = 0; e < 4; e++) { // both ends of both capsules
        const l = e < 2 ? i : j, w = 9 * l, k = 3 * l, o = n + 1 + (e >> 1) * 8 + (e & 1) * 3;
        const x = bump[o], y = bump[o + 1], z = bump[o + 2];
        ends[3 * e] = pos[k] + rot[w] * x + rot[w + 1] * y + rot[w + 2] * z;
        ends[3 * e + 1] = pos[k + 1] + rot[w + 3] * x + rot[w + 4] * y + rot[w + 5] * z;
        ends[3 * e + 2] = pos[k + 2] + rot[w + 6] * x + rot[w + 7] * y + rot[w + 8] * z;
      }
      const px = ends[0], py = ends[1], pz = ends[2], qx = ends[6], qy = ends[7], qz = ends[8];
      const ax = ends[3] - px, ay = ends[4] - py, az = ends[5] - pz;
      const bx = ends[9] - qx, by = ends[10] - qy, bz = ends[11] - qz;
      const rx = px - qx, ry = py - qy, rz = pz - qz;
      const a = ax * ax + ay * ay + az * az, e = bx * bx + by * by + bz * bz, f = bx * rx + by * ry + bz * rz;
      const c = ax * rx + ay * ry + az * rz, b = ax * bx + ay * by + az * bz, den = a * e - b * b;
      let s = den > 1e-9 ? min(max((b * f - c * e) / den, 0), 1) : 0.5, t = (b * s + f) / e;
      if (t < 0) { t = 0; s = min(max(-c / a, 0), 1); } else if (t > 1) { t = 1; s = min(max((b - c) / a, 0), 1); }
      let x = px + ax * s, y = py + ay * s, z = pz + az * s;
      let dx = qx + bx * t - x, dy = qy + by * t - y, dz = qz + bz * t - z;
      const gap = sqrt(dx * dx + dy * dy + dz * dz), depth = bump[n + 7] + bump[n + 15] - gap;
      if (depth <= 0 || gap < 1e-6) return;
      dx /= gap; dy /= gap; dz /= gap;
      x += dx * gap / 2; y += dy * gap / 2; z += dz * gap / 2;
      const p = 6 * i, r = 6 * j;
      const ox = vel[r] - vel[p], oy = vel[r + 1] - vel[p + 1], oz = vel[r + 2] - vel[p + 2];
      const vn = dx * (vel[r + 3] - vel[p + 3] + oy * z - oz * y) + dy * (vel[r + 4] - vel[p + 4] + oz * x - ox * z)
        + dz * (vel[r + 5] - vel[p + 5] + ox * y - oy * x);
      const push = cfg.bumpK * (depth - h * vn) - cfg.bumpC * vn, k = h * (cfg.bumpC + h * cfg.bumpK);
      if (push <= 0) return;
      addForce(j, x, y, z, dx, dy, dz, k, push);
      addForce(i, x, y, z, -dx, -dy, -dz, k, push);
    }

    // Featherstone's articulated-body algorithm. Muscles, joint limits and floor contacts are
    // springs taken at the end of the step (implicit), so stiff ones stay stable.
    function physics(tone) {
      const h = dtp, g = env.gravity, nx = env.nx, ny = env.ny;
      pose();
      for (let i = 0; i < N; i++) {
        const a = 6 * i, m = 36 * i, k = 3 * i, w = 9 * i;
        if (i > 0) {
          const p = 6 * parent[i], s = sign[i], ax = axis[i], v = qd[i];
          const sx = s * rot[w + ax], sy = s * rot[w + 3 + ax], sz = s * rot[w + 6 + ax];
          const px = pos[k], py = pos[k + 1], pz = pos[k + 2];
          const tx = py * sz - pz * sy, ty = pz * sx - px * sz, tz = px * sy - py * sx;
          S[a] = sx; S[a + 1] = sy; S[a + 2] = sz; S[a + 3] = tx; S[a + 4] = ty; S[a + 5] = tz;
          const ox = vel[p], oy = vel[p + 1], oz = vel[p + 2], lx = vel[p + 3], ly = vel[p + 4], lz = vel[p + 5];
          vel[a] = ox + sx * v; vel[a + 1] = oy + sy * v; vel[a + 2] = oz + sz * v;
          vel[a + 3] = lx + tx * v; vel[a + 4] = ly + ty * v; vel[a + 5] = lz + tz * v;
          bias[a] = (oy * sz - oz * sy) * v;
          bias[a + 1] = (oz * sx - ox * sz) * v;
          bias[a + 2] = (ox * sy - oy * sx) * v;
          bias[a + 3] = (oy * tz - oz * ty + ly * sz - lz * sy) * v;
          bias[a + 4] = (oz * tx - ox * tz + lz * sx - lx * sz) * v;
          bias[a + 5] = (ox * ty - oy * tx + lx * sy - ly * sx) * v;
        }
        for (let n = m; n < m + 36; n++) I[n] = 0;
        const M = mass[i];
        if (M === 0) {
          for (let n = a; n < a + 6; n++) P[n] = 0;
          continue;
        }
        // inertia about the torso's centre
        const x = mid[k], y = mid[k + 1], z = mid[k + 2];
        const r0 = rot[w], r1 = rot[w + 1], r2 = rot[w + 2], r3 = rot[w + 3], r4 = rot[w + 4];
        const r5 = rot[w + 5], r6 = rot[w + 6], r7 = rot[w + 7], r8 = rot[w + 8];
        const ixx = inertia[a], iyy = inertia[a + 1], izz = inertia[a + 2];
        const ixy = inertia[a + 3], ixz = inertia[a + 4], iyz = inertia[a + 5];
        const a0 = r0 * ixx + r1 * ixy + r2 * ixz, a1 = r0 * ixy + r1 * iyy + r2 * iyz, a2 = r0 * ixz + r1 * iyz + r2 * izz;
        const b0 = r3 * ixx + r4 * ixy + r5 * ixz, b1 = r3 * ixy + r4 * iyy + r5 * iyz, b2 = r3 * ixz + r4 * iyz + r5 * izz;
        const c0 = r6 * ixx + r7 * ixy + r8 * ixz, c1 = r6 * ixy + r7 * iyy + r8 * iyz, c2 = r6 * ixz + r7 * iyz + r8 * izz;
        const xx = a0 * r0 + a1 * r1 + a2 * r2 + M * (y * y + z * z);
        const yy = b0 * r3 + b1 * r4 + b2 * r5 + M * (x * x + z * z);
        const zz = c0 * r6 + c1 * r7 + c2 * r8 + M * (x * x + y * y);
        const xy = a0 * r3 + a1 * r4 + a2 * r5 - M * x * y;
        const xz = a0 * r6 + a1 * r7 + a2 * r8 - M * x * z;
        const yz = b0 * r6 + b1 * r7 + b2 * r8 - M * y * z;
        I[m] = xx; I[m + 7] = yy; I[m + 14] = zz;
        I[m + 1] = I[m + 6] = xy; I[m + 2] = I[m + 12] = xz; I[m + 8] = I[m + 13] = yz;
        I[m + 21] = I[m + 28] = I[m + 35] = M;
        I[m + 4] = I[m + 24] = -M * z; I[m + 5] = I[m + 30] = M * y;
        I[m + 9] = I[m + 19] = M * z; I[m + 11] = I[m + 31] = -M * x;
        I[m + 15] = I[m + 20] = -M * y; I[m + 16] = I[m + 26] = M * x;
        // momentum, and the force it takes to turn it
        const ox = vel[a], oy = vel[a + 1], oz = vel[a + 2], lx = vel[a + 3], ly = vel[a + 4], lz = vel[a + 5];
        const px = M * (lx + oy * z - oz * y), py = M * (ly + oz * x - ox * z), pz = M * (lz + ox * y - oy * x);
        const ax = xx * ox + xy * oy + xz * oz + M * (y * lz - z * ly);
        const ay = xy * ox + yy * oy + yz * oz + M * (z * lx - x * lz);
        const az = xz * ox + yz * oy + zz * oz + M * (x * ly - y * lx);
        P[a] = oy * az - oz * ay + ly * pz - lz * py - M * g * z;
        P[a + 1] = oz * ax - ox * az + lz * px - lx * pz;
        P[a + 2] = ox * ay - oy * ax + lx * py - ly * px + M * g * x;
        P[a + 3] = oy * pz - oz * py;
        P[a + 4] = oz * px - ox * pz + M * g;
        P[a + 5] = ox * py - oy * px;
      }

      // floor: a stiff damped spring along its normal, and friction capped by the load
      load.fill(0);
      for (let c = 0; c < touching; c++) {
        const i = cLink[c], w = 9 * i, k = 3 * i, a = 6 * i, n = 7 * c, r = spots[n + 4];
        const cx = spots[n + 1], cy = spots[n + 2], cz = spots[n + 3];
        if (land) {
          force[c] = 0;
          rugged(c, i, pos[k] + rot[w] * cx + rot[w + 1] * cy + rot[w + 2] * cz, pos[k + 1] + rot[w + 3] * cx + rot[w + 4] * cy + rot[w + 5] * cz,
                 pos[k + 2] + rot[w + 6] * cx + rot[w + 7] * cy + rot[w + 8] * cz, r, h);
          continue;
        }
        const x = pos[k] + rot[w] * cx + rot[w + 1] * cy + rot[w + 2] * cz - r * nx;
        const y = pos[k + 1] + rot[w + 3] * cx + rot[w + 4] * cy + rot[w + 5] * cz - r * ny;
        if (env.terrain > 0) {
          force[c] = 0;
          bumpy(c, i, x, y, pos[k + 2] + rot[w + 6] * cx + rot[w + 7] * cy + rot[w + 8] * cz, h);
          continue;
        }
        const depth = env.level - (base[0] + x) * nx - (base[1] + y) * ny;
        force[c] = 0;
        if (depth <= 0) continue;
        const z = pos[k + 2] + rot[w + 6] * cx + rot[w + 7] * cy + rot[w + 8] * cz;
        const vx = vel[a + 3] + vel[a + 1] * z - vel[a + 2] * y;
        const vy = vel[a + 4] + vel[a + 2] * x - vel[a] * z;
        const vz = vel[a + 5] + vel[a] * y - vel[a + 1] * x;
        const vn = vx * nx + vy * ny, vt = vx * ny - vy * nx;
        const f = cfg.floorK * (depth - h * vn) - cfg.floorC * vn;
        if (f <= 0) continue;
        touched(c, f, sqrt(vt * vt + vz * vz), h);
        const grip = min(cfg.floorGrip, env.friction * f / max(sqrt(vt * vt + vz * vz), 1e-9));
        addForce(i, x, y, z, nx, ny, 0, h * (cfg.floorC + h * cfg.floorK), f);
        addForce(i, x, y, z, ny, -nx, 0, h * grip, -grip * vt);
        addForce(i, x, y, z, 0, 0, 1, h * grip, -grip * vz);
      }
      for (let n = 0; n < B; n++) collide(16 * n, h);
      if (obs.n > 0) obstruct(h);
      if (cargo > 0 && armPoints.length > 0) packMeetsArms(h);
      if (env.wind) { // steady, with slow gusts
        const k = 3 * cfg.kickLink, t = steps * dt, gust = 1 + 0.5 * sin(1.7 * t) * sin(0.6 * t + 1);
        addForce(cfg.kickLink, mid[k], mid[k + 1], mid[k + 2], 0, 0, 1, 0, env.wind * gust);
      }
      if (hand.on) grip(h);
      for (let n = 0; n < pushes.length; n++) {
        const p = pushes[n];
        if (p.left <= 0) continue;
        p.left -= h;
        const i = p.link, w = 9 * i, k = 3 * i, x = p.at[0], y = p.at[1], z = p.at[2];
        const rx = pos[k] + rot[w] * x + rot[w + 1] * y + rot[w + 2] * z;
        const ry = pos[k + 1] + rot[w + 3] * x + rot[w + 4] * y + rot[w + 5] * z;
        const rz = pos[k + 2] + rot[w + 6] * x + rot[w + 7] * y + rot[w + 8] * z;
        addForce(i, rx, ry, rz, 1, 0, 0, 0, p.f[0]);
        addForce(i, rx, ry, rz, 0, 1, 0, 0, p.f[1]);
        addForce(i, rx, ry, rz, 0, 0, 1, 0, p.f[2]);
      }
      if (env.assist > 0) {
        rail(0, cfg.assistRoll, rot[7], vel[0], h);
        rail(1, cfg.assistTurn, -rot[6], vel[1], h);
        rail(5, cfg.assistSide, base[2], vel[5], h);
        if (cfg.hold) rail(2, cfg.assistHold, -rot[1], vel[2], h);
      }

      // from the hands and feet to the root
      for (let i = N - 1; i > 0; i--) {
        const a = 6 * i, m = 36 * i, p = 6 * parent[i], pm = 36 * parent[i];
        const v = qd[i], ahead = q[i] + h * v;
        // a passive joint is a damped spring; a muscle aims for a speed that closes the angle left
        let want = spring[i] * (rest[i] - ahead) - damp[i] * v, give = h * (damp[i] + h * spring[i]);
        if (kd[i] > 0) {
          const pace = own.servo * (target[i] - ahead), power = env.strength * tone, top = tMax[i] * power, k = kd[i] * power;
          want = k * (min(max(pace, -vMax[i]), vMax[i]) - v);
          give = h * k * (abs(pace) < vMax[i] ? 1 + h * own.servo : 1);
          if (abs(want) > top) { // a muscle at its limit pulls with that and no more
            give *= top / abs(want);
            want = want > 0 ? top : -top;
          }
          if (spring[i] > 0) { // a muscle with a tendon beside it
            want += spring[i] * (rest[i] - ahead) - damp[i] * v;
            give += h * (damp[i] + h * spring[i]);
          }
        }
        wanted[i] = want;
        soft[i] = give;
        const over = q[i] < lo[i] ? lo[i] : q[i] > hi[i] ? hi[i] : NaN;
        if (over === over) {
          want += cfg.limitK * (over - ahead) - cfg.limitC * v;
          give += h * (cfg.limitC + h * cfg.limitK);
        }
        let d = give, e = want;
        for (let r = 0; r < 6; r++) {
          const n = m + 6 * r;
          const s = I[n] * S[a] + I[n + 1] * S[a + 1] + I[n + 2] * S[a + 2]
                  + I[n + 3] * S[a + 3] + I[n + 4] * S[a + 4] + I[n + 5] * S[a + 5];
          U[a + r] = s;
          d += s * S[a + r];
          e -= S[a + r] * P[a + r];
        }
        D[i] = d;
        u[i] = e;
        const e1 = e / d;
        for (let r = 0; r < 6; r++) {
          const n = 6 * r, ur = U[a + r], s = ur / d;
          let f = P[a + r] + ur * e1;
          for (let b = 0; b < 6; b++) {
            const x = I[m + n + b] - s * U[a + b];
            I[pm + n + b] += x;
            f += x * bias[a + b];
          }
          P[p + r] += f;
        }
      }
      // the root: Cholesky solve of I * acc = -P
      for (let r = 0; r < 6; r++) {
        for (let b = 0; b <= r; b++) {
          let s = I[6 * r + b];
          for (let n = 0; n < b; n++) s -= L[6 * r + n] * L[6 * b + n];
          L[6 * r + b] = b === r ? 1 / sqrt(s) : s * L[7 * b];
        }
      }
      for (let r = 0; r < 6; r++) {
        let s = -P[r];
        for (let n = 0; n < r; n++) s -= L[6 * r + n] * acc[n];
        acc[r] = s * L[7 * r];
      }
      for (let r = 5; r >= 0; r--) {
        let s = acc[r];
        for (let n = r + 1; n < 6; n++) s -= L[6 * n + r] * acc[n];
        acc[r] = s * L[7 * r];
      }
      // and back out
      for (let i = 1; i < N; i++) {
        const a = 6 * i, p = 6 * parent[i];
        let s = u[i];
        for (let r = 0; r < 6; r++) {
          acc[a + r] = acc[p + r] + bias[a + r];
          s -= U[a + r] * acc[a + r];
        }
        s /= D[i];
        for (let r = 0; r < 6; r++) acc[a + r] += S[a + r] * s;
        qd[i] += h * s;
        q[i] += h * qd[i];
        torque[i] = wanted[i] - soft[i] * s;
      }
      const ox = vel[0], oy = vel[1], oz = vel[2], vx = vel[3], vy = vel[4], vz = vel[5];
      vel[3] += h * (acc[3] + oy * vz - oz * vy);
      vel[4] += h * (acc[4] + oz * vx - ox * vz);
      vel[5] += h * (acc[5] + ox * vy - oy * vx);
      for (let r = 0; r < 3; r++) {
        vel[r] += h * acc[r];
        base[r] += h * vel[3 + r];
      }
      const x = quat[0], y = quat[1], z = quat[2], w = quat[3], ax = 0.5 * h * vel[0], ay = 0.5 * h * vel[1], az = 0.5 * h * vel[2];
      const qx = x + ax * w + ay * z - az * y, qy = y + ay * w + az * x - ax * z;
      const qz = z + az * w + ax * y - ay * x, qw = w - ax * x - ay * y - az * z;
      const s = 1 / sqrt(qx * qx + qy * qy + qz * qz + qw * qw);
      quat[0] = qx * s; quat[1] = qy * s; quat[2] = qz * s; quat[3] = qw * s;
    }

    /* the network */
    const NI = cfg.nIn, ways = cfg.nMidWays + 2 * cfg.nSideWays, midIn = cfg.nMid, sideIn = cfg.nSided, midW = cfg.nMidWays, sideW = cfg.nSideWays;
    // constants that a brain may bring along in brain.params
    const constants = () => ({ byOrder: false, leak: 0, fade: 0, kick: 0, servo: 0, scale: cfg.scale, f0: 0, f1: 0, bodyFrame: false, holdClock: false, turnClock: false });
    let own = constants();
    function tune(params = {}) {
      const p = { ...cfg, ...params };
      own.leak = Math.exp(-dt / p.tau);
      own.fade = Math.exp(-dt / p.tauMuscle);
      own.kick = (1 - own.fade) / (p.fullRate * dt);
      own.servo = p.servo;
      own.scale = { ...cfg.scale, ...params.scale };
      [own.f0, own.f1] = p.paceClock;
      own.byOrder = cfg.commands && (!cfg.geneClock || !!params.paceClock);
      own.holdClock = !!params.holdClock; // a stopped pacemaker keeps firing at its last phase
      own.turnClock = !!params.turnClock; // the pacemaker also runs for turning on the spot
      own.bodyFrame = !!params.bodyFrame; // balance senses in the trunk's own frame, for a lying body
      // for the brains that take over in the middle of a step, see listen():
      own.listen = params.listen ?? null; // s for which it listens first
      own.window = params.phase || null; // [from, to] of the pacemaker in which it may take over, in cycles; left and right are alike
      own.fastest = params.fastest || 0; // m/s from which it can do it
      own.slowest = params.slowest ?? 2.2; // and, for the front flip, the least it needs
      own.gather = params.gather || 0.8; // s for the highest jump
    }
    tune();
    const mirrorIn = i => (i < midIn ? i : i < midIn + sideIn ? i + sideIn : i - sideIn);
    const sense = new Float64Array(NI), charge = new Float64Array(NI), inSpk = new Uint8Array(T * NI);
    const drive = new Float64Array(NM), noise = new Float64Array(NM); // per muscle, -1..1; noise is for training
    // what depends on the numbers of hidden neurons and of motor neurons per direction (the pool),
    // which may differ from brain to brain
    let net = { H: 0, K: 0 };
    // the brain for walking and, if there are any, one for getting up, one for the flip, one for the jump and one for the front flip
    const seats = [{ net, own }, ...[1, 2, 3, 4].map(() => ({ net: { H: 0, K: 0 }, own: constants() }))];
    function use(n) {
      ({ net, own } = seats[n]);
      if (!own.leak) tune();
    }
    const forget = () => { for (const { net: other } of seats.slice(1)) other.H = other.K = 0; habit.born = null; };
    function resize(H, K) {
      if (net.H === H && net.K === K) return;
      const M = ways * K;
      Object.assign(net, {
        H, K, M, wIn: new Float32Array(NI * H), wRec: new Float32Array(H * H), wOut: new Float32Array(H * M),
        biasH: new Float32Array(H), thH: new Float32Array(H), vH: new Float32Array(H), curH: new Float32Array(H),
        fired: new Int32Array(H), hidSpk: new Uint8Array(T * H), hidV: new Float32Array(T * H),
        biasM: new Float32Array(M), thM: new Float32Array(M), vM: new Float32Array(M), curM: new Float32Array(M),
        active: new Float64Array(M), motSpk: new Uint8Array(T * M),
      });
    }

    // Unfold a genome, the left half of a mirrored brain, into the whole brain.
    function loadHalf(genomes, start, H, K) {
      resize(H, K);
      const half = H / 2, { M, wIn, wRec, wOut, biasH, thH, biasM, thM } = net, midM = midW * K, sideM = sideW * K, twin = j => (j + half) % H;
      let at = start;
      for (let i = 0; i < NI; i++) {
        for (let j = 0; j < half; j++) wIn[i * H + j] = wIn[mirrorIn(i) * H + j + half] = genomes[at++];
      }
      for (let i = 0; i < H; i++) {
        for (let j = 0; j < half; j++) wRec[i * H + j] = wRec[twin(i) * H + j + half] = genomes[at++];
      }
      for (let i = 0; i < H; i++) { // motor neurons on the midline listen to both halves alike
        for (let j = 0; j < midM + sideM; j++) {
          const w = genomes[at++];
          if (j >= midM) wOut[i * M + j] = wOut[twin(i) * M + j + sideM] = w;
          else if (i < half) wOut[i * M + j] = wOut[twin(i) * M + j] = w;
        }
      }
      for (let j = 0; j < half; j++) biasH[j] = biasH[j + half] = genomes[at++];
      for (let j = 0; j < half; j++) thH[j] = thH[j + half] = genomes[at++];
      for (const [to, n] of [[biasM, midM + sideM], [thM, midM + sideM]]) {
        for (let j = 0; j < n; j++) {
          to[j] = genomes[at++];
          if (j >= midM) to[j + sideM] = to[j];
        }
      }
      setClock(genomes[at]);
    }

    // A whole brain, not mirrored: { w_in, w_rec, w_out, bias_h, th_h, bias_m, th_m, freq }.
    function loadWhole(b, H, K) {
      resize(H, K);
      net.wIn.set(b.w_in); net.wRec.set(b.w_rec); net.wOut.set(b.w_out);
      net.biasH.set(b.bias_h); net.thH.set(b.th_h); net.biasM.set(b.bias_m); net.thM.set(b.th_m);
      setClock(b.freq ? b.freq[0] : 0);
    }
    function setClock(gene) {
      const [slow, fast] = cfg.clock;
      life.hertz = slow * (fast / slow) ** (1 / (1 + Math.exp(-gene)));
    }

    // for the fitness, measured only during lives in evolution
    const calmness = { on: false, jerk: 0, shake: 0, slow: new Float64Array(N), slower: new Float64Array(N), last: new Float64Array(NM) };
    const life = { rising: false, down: 0, standing: 0, falls: 0, getUps: 0, stretch: 0, stretchStart: 0, longest: 0, kickTime: -9, time: 0, distance: 0, spikes: 0, spent: 0, tilt: 0, fell: false, fallTime: 0, hertz: 1,
                   base: 0, spikeCost: 0, effort: 0, tickSpikes: 0, pushed: false, kicks: 0, facing: 0, phase: 0,
                   flip: null, flipWay: 1, flipTime: 0, aloft: 0, turned: 0, over: false, flips: 0, flipsLanded: 0, // flipWay: 1 back, -1 front
                   jump: null, jumpTime: 0, charge: 0, held: 0, high: 0, highest: 0, jumps: 0, jumpsLanded: 0 };
    const push0 = { link: 0, point: new Float64Array(3), impulse: new Float64Array(3) };
    let rng = 0, nextPush = 0, steps = 0, nFired = 0, startX = 0, work = 0, stand = 1;
    const kicked = []; // times of kicks that are not yet survived
    function random() {
      rng = (rng + 0x6d2b79f5) | 0;
      let t = imul(rng ^ (rng >>> 15), 1 | rng);
      t = (t + imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    }
    const between = range => range[0] + (range[1] - range[0]) * random();

    function calm() {
      if (net.H) for (const a of [net.vH, net.vM, net.active]) a.fill(0);
      charge.fill(0.5);
      nFired = 0;
    }

    function setFloor(tilt) { // the floor turns about the point under the root
      const x = base[0], y = (env.level - x * env.nx) / env.ny;
      env.tilt = tilt;
      env.nx = -sin(tilt);
      env.ny = cos(tilt);
      env.level = x * env.nx + y * env.ny;
    }

    function reset(seed) {
      rng = seed | 0;
      use(0); // also when the last life ended while getting up
      calm();
      for (const a of [base, vel, qd, acc, torque, force, load, quat]) a.fill(0);
      quat[3] = 1;
      target.set(rest);
      for (let i = 1; i < N; i++) q[i] = min(max(rest[i] + 0.06 * (random() - 0.5), lo[i]), hi[i]);
      for (const p of pushes) p.left = 0;
      const tilt = env.tilt;
      env.nx = 0; env.ny = 1; env.level = 0;
      setFloor(tilt);
      pose();
      let lowest = 0;
      for (let c = 0; c < C; c++) lowest = min(lowest, reach(c));
      base[1] = -lowest;
      vel[3] = 0.1 * (2 * random() - 1); // never perfectly still
      vel[5] = 0.1 * (2 * random() - 1);
      steps = 0;
      wait.fill(0);
      hand.on = false;
      nextPush = between(cfg.pushFirst);
      kicked.length = 0;
      life.time = life.distance = life.spikes = life.spent = life.tilt = life.fallTime = life.base = life.spikeCost = 0;
      life.effort = life.tickSpikes = life.kicks = life.facing = life.phase = 0;
      life.fell = life.pushed = false;
      slip = 0;
      startX = feetX();
      let h = imul(seed | 0, 0x9e3779b1) ^ 0x5bd1e995; // apart from random(), so that flat lives stay as they were
      for (let n = 0; n < phases.length; n++) {
        h = imul(h ^ (h >>> 15), 0x2c1b3c6d) + n;
        phases[n] = (h >>> 0) / 4294967296 * 2 * Math.PI;
      }
      calmness.jerk = calmness.shake = 0;
      for (const a of [calmness.slow, calmness.slower, calmness.last, past]) a.fill(0);
      life.kickTime = -9;
      life.down = life.standing = life.falls = life.getUps = life.stretch = life.stretchStart = life.longest = 0;
      life.rising = false;
      life.flip = null;
      life.flipWay = 1;
      life.flips = life.flipsLanded = life.jumps = life.jumpsLanded = life.charge = life.high = life.highest = 0;
      life.jump = null;
      ear.seat = env.jump = 0;
      back.on = false;
      drift.fill(0);
      env.getUp = env.startFlip = env.jumpHold = pressed = false;
      if (seats[2].net.H || seats[4].net.H) env.flip = 0; // the last life may have ended in a flip
      habit.resting = habit.error = habit.ordered = 0;
      fore.count = fore.seen = 0;
      fore.used.fill(0);
      fore.error.fill(0);
      pause(HABIT.warm);
      stand = base[1];
      if (obs.n > 0) {
        obs.n = 0;
        obs.change++;
        knock.fill(0);
      }
      if (env.clutter > 0 || env.stairs > 0) strew(seed);
    }
    const reach = c => { // height of a touch point relative to the root
      const w = 9 * cLink[c], n = 7 * c;
      return pos[3 * cLink[c] + 1] + rot[w + 3] * spots[n + 1] + rot[w + 4] * spots[n + 2] + rot[w + 5] * spots[n + 3]
        - spots[n + 4];
    };
    function feetX() {
      let sum = 0;
      for (let n = 0; n < footLinks.length; n++) sum += mid[3 * footLinks[n]];
      return base[0] + sum / footLinks.length;
    }

    // Tip the standing body rigidly about the ground between its feet: it leans by angle towards the
    // direction (radians from forward to the right) and keeps turning that way at spin rad/s.
    function tip(direction, angle, spin) {
      const ax = sin(direction), az = -cos(direction), s = sin(angle / 2), w = cos(angle / 2); // axis: up x direction
      const [x, y, z, v] = quat, px = feetX(), dx = base[0] - px, dy = base[1], dz = base[2];
      quat[0] = w * x + ax * s * v - az * s * y;
      quat[1] = w * y + az * s * x - ax * s * z;
      quat[2] = w * z + az * s * v + ax * s * y;
      quat[3] = w * v - ax * s * x - az * s * z;
      const c = cos(angle), n = sin(angle), along = (ax * dx + az * dz) * (1 - c);
      const bx = dx * c - az * dy * n + ax * along, by = dy * c + (az * dx - ax * dz) * n, bz = dz * c + ax * dy * n + az * along;
      base[0] = px + bx; base[2] = bz;
      vel[0] = ax * spin; vel[1] = 0; vel[2] = az * spin;
      vel[3] = -az * spin * by; vel[4] = (az * bx - ax * bz) * spin; vel[5] = ax * spin * by;
      pose();
      let lowest = 0;
      for (let c = 0; c < C; c++) lowest = min(lowest, reach(c));
      base[1] = -lowest;
      life.kickTime = life.time;
    }

    // Impulse at a world point, spread over some seconds.
    function push(link, point, impulse, seconds = cfg.pushTime) {
      let slot = pushes[0];
      for (const p of pushes) if (p.left < slot.left) slot = p;
      const w = 9 * link, k = 3 * link, n = max(Math.round(seconds / dtp), 1);
      const x = point[0] - base[0] - pos[k], y = point[1] - base[1] - pos[k + 1], z = point[2] - base[2] - pos[k + 2];
      for (let r = 0; r < 3; r++) {
        slot.at[r] = rot[w + r] * x + rot[w + 3 + r] * y + rot[w + 6 + r] * z;
        slot.f[r] = impulse[r] / (n * dtp);
      }
      slot.link = link;
      slot.left = (n - 0.5) * dtp;
    }

    // Push the chest so that the whole body would gain this velocity.
    function shove(x, y, z) {
      const { point, impulse } = push0, k = 3 * cfg.kickLink;
      push0.link = cfg.kickLink;
      for (let r = 0; r < 3; r++) point[r] = base[r] + mid[k + r];
      impulse[0] = x * totalMass; impulse[1] = y * totalMass; impulse[2] = z * totalMass;
      push(cfg.kickLink, point, impulse);
      kicked.push(life.time);
      life.kickTime = life.time;
      life.pushed = true;
    }

    // Every sense is a pair of neurons, one per direction, that fire faster the larger the signal.
    const pair = (i, j, x) => { sense[i] = x; sense[j] = -x; };
    function hinges(list, values, zero, size) {
      for (let n = 0; n < list.length; n++) {
        const { link: l, plus, minus } = list[n];
        const x = values[l] - (zero ? rest[l] : 0), full = size || (x > 0 ? hi[l] - rest[l] : rest[l] - lo[l]);
        sense[plus] = x / max(full, 0.05);
        sense[minus] = -sense[plus];
      }
    }
    // The pacemaker's pace: a gene, or, in a body that takes orders, set by the ordered speed.
    const hertz = () => (life.rising ? 0 : !own.byOrder ? life.hertz : abs(env.speed) < 0.1 && !(own.turnClock && abs(env.turn) >= 0.1) ? 0 : own.f0 + own.f1 * abs(env.speed));

    function feel() {
      sense.fill(0);
      const l = midIn, r = midIn + sideIn, { scale } = own;
      if (!env.numb && own.bodyFrame) {
        const along = c => vel[3] * rot[c] + vel[4] * rot[3 + c] + vel[5] * rot[6 + c];
        const about = c => vel[0] * rot[c] + vel[1] * rot[3 + c] + vel[2] * rot[6 + c];
        pair(0, 1, -rot[3] / scale.lean);
        pair(2, 3, -about(2) / scale.spin);
        pair(4, 5, along(0) / scale.drift);
        pair(r, l, -rot[5] / scale.lean);
        pair(r + 1, l + 1, about(0) / scale.spin);
        pair(r + 2, l + 2, -about(1) / scale.turn);
        pair(r + 3, l + 3, along(2) / scale.drift);
      } else if (!env.numb) {
        const n = 1 / sqrt(rot[0] * rot[0] + rot[6] * rot[6] + 1e-12);
        const fx = rot[0] * n, fz = rot[6] * n; // where the body faces on the ground
        // life.facing is where it should face, positive to the right like an ordered turn
        const astray = atan2(fz, fx) - life.facing, wrapped = atan2(sin(astray), cos(astray));
        pair(0, 1, (rot[1] * fx + rot[7] * fz) / scale.lean);
        pair(2, 3, (vel[0] * fz - vel[2] * fx) / scale.spin);
        pair(4, 5, (vel[3] * fx + vel[5] * fz) / scale.drift);
        pair(r, l, (rot[7] * fx - rot[1] * fz) / scale.lean);
        pair(r + 1, l + 1, (vel[0] * fx + vel[2] * fz) / scale.spin);
        pair(r + 2, l + 2, -vel[1] / scale.turn);
        pair(r + 3, l + 3, (vel[5] * fx - vel[3] * fz) / scale.drift);
        pair(r + 4, l + 4, wrapped / scale.heading);
      }
      if (!env.numb) {
        hinges(cfg.angles, q, true, 0);
        hinges(cfg.speeds, qd, false, scale.speed);
        for (let s = 0; s < NS; s++) sense[cfg.sensors[s].sense] = load[s] / scale.load;
      }
      if (eyes && env.eyes && !env.numb) {
        for (let n = 0; n < eyes.rays.length; n++) {
          const { plus, minus } = eyes.rays[n], v = sight.value[n];
          if (abs(v) > eyes.least) sense[v > 0 ? plus : minus] = abs(v) / eyes.most; // at most 1 counts
        }
      }
      // the pacemaker: sine and cosine; the right side gets them half a cycle later
      const c = cfg.at.clock;
      if (hertz() > 0 || (own.holdClock && !life.rising)) {
        pair(c, c + sideIn, sin(life.phase));
        pair(c + 1, c + 1 + sideIn, cos(life.phase));
      }
      if (cfg.commands && !life.rising) { // orders wait until it stands
        const o = cfg.at.order, half = cfg.command.speed / 2;
        sense[o] = env.speed / half;
        sense[o + 1] = (env.speed < 0 ? -env.speed : env.speed - half) / half; // alone it means backwards
        sense[o + 2] = env.flip;
        if (env.jump > 0) { sense[o] = env.jump; sense[o + 1] = 0; }
        pair(cfg.at.turn + sideIn, cfg.at.turn, env.turn / cfg.command.turn);
      }
    }

    /* Eyes. A look follows every ray from the head to the first thing it meets: ground or obstacle, not the own limbs.
       What the body expects is flat, level ground under its lowest sole. Where that is it knows from its joint angles and
       from the lean of its pelvis, which it feels. The value is how much higher (or, below 0, lower) than that plane the
       met point is, in metres. */
    const eyes = cfg.eyes, sight = eyes && { from: new Float64Array(3), to: new Float64Array(3 * eyes.rays.length), value: new Float64Array(eyes.rays.length) };
    const close = []; // the obstacles near enough to be seen
    function look() {
      const { link, from, rays, reach: most } = eyes, { to, value } = sight, w = 9 * link, k = 3 * link;
      const [x, y, z] = [0, 1, 2].map(r => base[r] + pos[k + r] + rot[w + 3 * r] * from[0] + rot[w + 3 * r + 1] * from[1] + rot[w + 3 * r + 2] * from[2]);
      sight.from[0] = x; sight.from[1] = y; sight.from[2] = z;
      let sole = Infinity;
      for (let c = 0; c < C; c++) if (cSensor[c] >= 0) sole = min(sole, reach(c));
      const up = y - base[1] - sole, rough = land !== null || env.terrain > 0;
      close.length = 0;
      for (let o = 0; o < obs.n; o++) {
        const a = obs.pos[3 * o] - x, b = obs.pos[3 * o + 2] - z, far = most / 2 + obs.bound[o];
        if (a * a + b * b < far * far) close.push(o);
      }
      for (let n = 0; n < rays.length; n++) {
        const d = rays[n].dir, dx = rot[w] * d[0] + rot[w + 1] * d[1] + rot[w + 2] * d[2], dy = rot[w + 3] * d[0] + rot[w + 4] * d[1] + rot[w + 5] * d[2];
        const dz = rot[w + 6] * d[0] + rot[w + 7] * d[1] + rot[w + 8] * d[2];
        // only from 0.8 m above the expected ground to 0.7 m below it: what is beyond is at the limit anyway
        const end = dy < -0.01 ? min((up + 0.7) / -dy, most) : most;
        let s = dy < -0.01 ? min(max((up - 0.8) / -dy, 0), end) : 0, met = false;
        if (!rough) { // one plane
          const fall = dx * env.nx + dy * env.ny, above = x * env.nx + y * env.ny - env.level;
          const at = fall < -1e-6 ? above / -fall : Infinity;
          met = at < end;
          s = met ? max(at, 0) : end;
        } else { // four steps that stop short of every slope below 0.7, then two along the line through the last two points
          const steep = 0.7 * sqrt(dx * dx + dz * dz) - dy;
          let gap = y + s * dy - heightAt(x + s * dx, z + s * dz), last = s, before = gap;
          for (let i = 0; i < 6; i++) {
            if (gap <= 0.005 && i < 4) break;
            const step = i < 4 || before - gap < 1e-6 ? gap / max(steep, 0.1) : gap * (s - last) / (before - gap);
            last = s;
            before = gap;
            s = min(max(s + step, 0), end);
            gap = y + s * dy - heightAt(x + s * dx, z + s * dz);
            if (s >= end && gap > 0) break;
          }
          met = gap < 0.05;
        }
        for (const o of close) {
          const at = cross(o, x, y, z, dx, dy, dz);
          if (at < s) { s = at; met = true; }
        }
        to[3 * n] = x + s * dx; to[3 * n + 1] = y + s * dy; to[3 * n + 2] = z + s * dz;
        const rise = up + s * dy; // where nothing is expected and nothing is met there is nothing to tell
        value[n] = met ? rise : min(rise, 0);
      }
    }
    // Metres along a ray of length 1 to an obstacle, or Infinity.
    function cross(o, x, y, z, dx, dy, dz) {
      const a = 3 * o, w = 9 * o, R = obs.rot, size = obs.size, ex = x - obs.pos[a], ey = y - obs.pos[a + 1], ez = z - obs.pos[a + 2];
      const along = ex * dx + ey * dy + ez * dz, off = ex * ex + ey * ey + ez * ez - along * along, bound = obs.bound[o];
      if (off > bound * bound || along > 0) return Infinity;
      const ball = (b, c) => { const h = b * b - c; return h < 0 ? Infinity : -b - sqrt(h); }; // s^2 + 2 b s + c = 0
      if (obs.shape[o] === SPHERE) return ball(along, off + along * along - size[a] * size[a]);
      const px = R[w] * ex + R[w + 3] * ey + R[w + 6] * ez, py = R[w + 1] * ex + R[w + 4] * ey + R[w + 7] * ez, pz = R[w + 2] * ex + R[w + 5] * ey + R[w + 8] * ez;
      const vx = R[w] * dx + R[w + 3] * dy + R[w + 6] * dz, vy = R[w + 1] * dx + R[w + 4] * dy + R[w + 7] * dz, vz = R[w + 2] * dx + R[w + 5] * dy + R[w + 8] * dz;
      if (obs.shape[o] === BOX) {
        let near = -Infinity, far = Infinity;
        const slab = (p, v, h) => {
          const m = 1 / (abs(v) < 1e-9 ? 1e-9 : v), t = -p * m, r = h * abs(m);
          near = max(near, t - r);
          far = min(far, t + r);
        };
        slab(px, vx, size[a]); slab(py, vy, size[a + 1]); slab(pz, vz, size[a + 2]);
        return near < far && near > 0 ? near : Infinity;
      }
      // a log: its round side, or the ball at the end that is nearer; its axis is y
      const r = size[a], half = size[a + 1], q = max(vx * vx + vz * vz, 1e-9), s = ball((px * vx + pz * vz) / q, (px * px + pz * pz - r * r) / q);
      if (s === Infinity || abs(py + s * vy) <= half) return s;
      const end = py + s * vy > 0 ? half : -half, oy = py - end;
      return ball(px * vx + oy * vy + pz * vz, px * px + oy * oy + pz * pz - r * r);
    }

    // The senses of up to 0.2 s ago, for a body whose nerves are slow.
    const LAGS = Math.ceil(0.2 / dt) + 1;
    let past = new Float64Array(LAGS * NI); // the senses of the last 0.2 s
    function delay() {
      const now = steps % LAGS, then = (steps + LAGS - min(Math.round(env.sag / dt), LAGS - 1)) % LAGS;
      past.set(sense, now * NI);
      // the pacemaker and the orders are not felt, so they are not late
      for (let i = 0; i < NI; i++) if (!cfg.inner[i]) sense[i] = past[then * NI + i];
    }

    /* Learning how late the senses are, and leading them by that. From what it felt a tick ago and from its own commands
       the body foresees what it will feel next: a small linear model (fore.model, see foresight below) that a hidden copy
       of it found on plain ground. It does so for commands of 0 to 10 ticks ago, and the delay whose forecasts fail least
       over the last seconds is how late its nerves are. Then it runs the model on over the commands that it has given
       since, and feels a good part of that change now. It is never told the delay. */
    const LEAD = { most: 10, gain: 0.7, fade: Math.exp(-cfg.dtTick / 2), margin: 0.97, sure: 25, cap: 1.5, deaf: 25 }; // deaf: errors above 5 usual ones count no more
    const sensed = [[0, 1], [2, 3], [4, 5], ...[0, 1, 2, 3, 4].map(n => [midIn + sideIn + n, midIn + n]), ...[...cfg.angles, ...cfg.speeds].map(h => [h.plus, h.minus]), ...cfg.sensors.map(l => [l.sense, -1])];
    const NF = sensed.length, ND = NF + NM + 4, KEEP = 2 * LEAD.most + 2;
    const fore = { model: null, ticks: 0, seen: 0, watch: false, on: false, leads: false, error: new Float64Array(LEAD.most + 1), count: 0, size: NF, width: ND,
                   felt: new Float64Array(KEEP * NF), given: new Float64Array(KEEP * NM), clock: new Float64Array(2 * KEEP), used: new Float64Array(NM),
                   next: new Float64Array(NF), part: new Float64Array(NF), change: new Float64Array(NF) };
    const ago = n => ((fore.count - 1 - n) % KEEP + KEEP) % KEEP; // the place of n ticks ago
    const capped = v => min(max(v, -LEAD.cap), LEAD.cap);
    // The forecast of the change within a tick, but for the commands; x: the senses, n: of how many ticks ago the clock is.
    function expect(x, at, n, out) {
      const { weights } = fore.model, c = 2 * ago(n);
      out.fill(0);
      const more = (v, a) => { if (v) for (let i = 0, w = a * NF; i < NF; i++) out[i] += v * weights[w + i]; };
      for (let a = 0; a < NF; a++) more(x[at + a], a);
      more(fore.clock[c], NF + NM); more(fore.clock[c + 1], NF + NM + 1); more(env.speed / 2, NF + NM + 2); more(1, NF + NM + 3);
    }
    function urge(n, out) { // and what the commands of n ticks ago add to it
      const { weights } = fore.model, g = NM * ago(n);
      for (let m = 0; m < NM; m++) {
        const v = fore.given[g + m];
        if (v) for (let i = 0, w = (NF + m) * NF; i < NF; i++) out[i] += v * weights[w + i];
      }
    }
    function foresee(t) { // in every substep of the walking brain, after it has felt
      for (let m = 0; m < NM; m++) fore.used[m] += drive[m];
      if (t === 0) {
        fore.count++;
        const here = ago(0) * NF;
        for (let i = 0; i < NF; i++) fore.felt[here + i] = capped(sense[sensed[i][0]]);
        for (let m = 0, g = ago(0) * NM; m < NM; m++) { fore.given[g + m] = fore.used[m] / T; fore.used[m] = 0; }
        fore.clock[2 * ago(0)] = sin(life.phase); fore.clock[2 * ago(0) + 1] = cos(life.phase);
        fore.leads = false;
        if (fore.model && fore.count > 2 * LEAD.most) {
          if (env.learning && fore.count > LEAD.sure) judge();
          if (fore.ticks > 0) lead();
        }
      }
      if (!fore.leads) return;
      for (let i = 0; i < NF; i++) {
        const [plus, minus] = sensed[i], d = fore.change[i];
        sense[plus] += d;
        if (minus >= 0) sense[minus] -= d;
      }
    }
    function judge() {
      const { noise } = fore.model, { felt, error, next, part } = fore, was = ago(1) * NF, here = ago(0) * NF;
      expect(felt, was, 0, next);
      let best = 0;
      for (let k = 0; k <= LEAD.most; k++) {
        part.set(next);
        urge(k, part);
        let sum = 0;
        for (let i = 0; i < NF; i++) sum += min((felt[here + i] - felt[was + i] - part[i]) ** 2 / noise[i], LEAD.deaf);
        error[k] = error[k] * LEAD.fade + sum / NF;
        if (error[k] < error[best]) best = k;
      }
      if (++fore.seen > LEAD.sure && best !== fore.ticks && error[best] < LEAD.margin * error[fore.ticks]) fore.ticks = best;
    }
    function lead() {
      const { felt, next, part, change } = fore, here = ago(0) * NF;
      for (let i = 0; i < NF; i++) next[i] = felt[here + i];
      for (let n = fore.ticks - 1; n >= 0; n--) {
        expect(next, 0, n, part);
        urge(n, part);
        for (let i = 0; i < NF; i++) next[i] = capped(next[i] + part[i]);
      }
      for (let i = 0; i < NF; i++) change[i] = LEAD.gain * (next[i] - felt[here + i]);
      fore.leads = true;
    }
    function unled(ticks = 0) { // as if it had learned nothing of this, or as it was saved
      fore.ticks = min(max(Math.round(ticks) || 0, 0), LEAD.most);
      fore.seen = fore.count = 0;
      fore.leads = false;
      fore.error.fill(0);
    }

    // One substep of the network; returns its spikes.
    function think(t) {
      const { H, M, wIn, wRec, wOut, biasH, thH, vH, curH, fired, hidSpk, hidV, biasM, thM, vM, curM, active, motSpk } = net;
      const { leak, fade, kick } = own;
      feel();
      if (env.sag > 0) delay();
      if (fore.on) foresee(t);
      curH.set(biasH);
      for (let i = 0; i < NI; i++) {
        inSpk[t * NI + i] = 0;
        if (!(sense[i] > 0)) continue;
        charge[i] += min(sense[i], 1);
        if (charge[i] < 1) continue;
        charge[i] -= 1;
        inSpk[t * NI + i] = 1;
        for (let j = 0, w = i * H; j < H; j++) curH[j] += wIn[w + j];
      }
      for (let n = 0; n < nFired; n++) {
        for (let j = 0, w = fired[n] * H; j < H; j++) curH[j] += wRec[w + j];
      }
      nFired = 0;
      for (let j = 0; j < H; j++) {
        const v = vH[j] * leak + curH[j], s = v >= thH[j] ? 1 : 0;
        hidV[t * H + j] = v;
        hidSpk[t * H + j] = s;
        vH[j] = s ? 0 : v;
        if (s) fired[nFired++] = j;
      }
      curM.set(biasM);
      for (let n = 0; n < nFired; n++) {
        for (let j = 0, w = fired[n] * M; j < M; j++) curM[j] += wOut[w + j];
      }
      let count = nFired;
      for (let j = 0; j < M; j++) {
        const v = vM[j] * leak + curM[j], s = v >= thM[j] ? 1 : 0;
        motSpk[t * M + j] = s;
        vM[j] = s ? 0 : v;
        active[j] = active[j] * fade + s * kick;
        count += s;
      }
      return count;
    }

    function pooled(way) {
      const { K, active } = net;
      let sum = 0;
      for (let n = way * K; n < (way + 1) * K; n++) sum += active[n];
      return sum / K;
    }

    function aim(link, x) {
      const y = min(max(x, -1), 1);
      target[link] = rest[link] + y * (y > 0 ? hi[link] - rest[link] : rest[link] - lo[link]);
    }

    // Move for one substep of the network; the muscle targets are already set.
    function move(tone) {
      for (let n = 0; n < cfg.physSteps; n++) {
        physics(tone);
        if (obs.n > 0) moveCrates(dtp);
      }
      work = 0;
      for (let n = 0; n < NM; n++) work += abs(torque[cfg.muscles[n].link]);
      steps++;
    }

    function hasFallen() { // the head or the trunk touched the floor, or the body sank down
      for (let c = 0; c < C; c++) if (cLethal[c] && force[c] > 0) return true;
      return high() < cfg.minHeight;
    }

    // Jerk is the change of the muscle commands; shaking is what is left of the joints' speeds after
    // two low-pass filters have taken out the slow movement.
    const settle = 1 - Math.exp(-2 * Math.PI * cfg.shakeHertz * dt);
    function watch() {
      const { slow, slower, last } = calmness;
      let jerk = 0, shake = 0;
      for (let n = 0; n < NM; n++) {
        jerk += abs(drive[n] - last[n]);
        last[n] = drive[n];
        const i = cfg.muscles[n].link;
        slow[i] += settle * (qd[i] - slow[i]);
        const high = qd[i] - slow[i];
        slower[i] += settle * (high - slower[i]);
        shake += (high - slower[i]) * (high - slower[i]);
      }
      calmness.jerk += jerk / NM;
      calmness.shake += shake / NM * dt;
    }

    // A fallen body with a second brain: after a moment on the ground, or when asked, that brain takes
    // over with full muscles, until the body has stood for half a second.
    function lie() {
      if (inHand()) { // nobody gets up in the air
        env.getUp = false;
        life.standing = 0;
        if (!life.rising) life.down = min(life.down, 0.3);
      }
      if (!life.rising) {
        if (!env.getUp && !(env.autoGetUp && life.down > 0.8)) return;
        life.rising = true;
        life.down = life.standing = 0;
        use(1);
        calm();
      }
      env.getUp = false;
      life.standing = high() > 0.9 * stand && life.tilt < 0.2 ? life.standing + cfg.dtTick : 0;
      if (life.standing > 0.5) {
        life.fell = false;
        life.getUps++;
        life.facing = atan2(rot[6], rot[0]);
        life.stretchStart = life.distance;
      } else if (life.down < 8) return;
      life.rising = false; // it stands, or it lies down again for the next try
      life.down = 0;
      use(0);
      calm();
    }

    /* A second brain that is to move a walking body listens first: for some tenths of a second it feels what the
       body does and thinks along, but its muscles are not connected. Then it takes over in a good part of the
       step, with its thoughts as they are. A brain that starts from silence loses the balance meanwhile. */
    const ear = { seat: 0, time: 0, fired: 0, speed: 0, charge: new Float64Array(NI), mine: new Float64Array(NI), late: new Float64Array(LAGS * NI) };
    function attend(seat) {
      const { net: { vH, vM, active } } = seats[seat];
      ear.seat = seat;
      ear.time = ear.fired = 0;
      ear.charge.fill(0.5);
      ear.late.set(past);
      for (const a of [vH, vM, active]) a.fill(0);
    }
    function listen(t) { // before the walking brain thinks, with the orders of the other one
      const seat = ear.seat, fired = nFired, { speed, turn, flip } = env;
      ear.mine.set(charge);
      charge.set(ear.charge);
      env.speed = env.turn = 0;
      env.flip = 1;
      env.jump = seat === 3 ? life.charge : 0;
      nFired = ear.fired;
      [past, ear.late] = [ear.late, past];
      use(seat);
      think(t);
      use(0);
      [past, ear.late] = [ear.late, past];
      ear.fired = nFired;
      nFired = fired;
      env.jump = 0;
      env.flip = flip;
      env.turn = turn;
      env.speed = speed;
      ear.charge.set(charge);
      charge.set(ear.mine);
    }
    /* After a flip out of a run the walking brain goes on running. So it listens, too, from the moment the body is
       upright again: it gets its own senses and orders, its pacemaker runs on from the place in the step where the
       legs are, and only its muscles are not connected yet. */
    const back = { on: false, fired: 0, charge: new Float64Array(NI), mine: new Float64Array(NI), late: new Float64Array(LAGS * NI), speed: 0, turn: 0 };
    const hips = ["left hip", "right hip"].map(n => links.findIndex(l => l.name === n));
    function awaken() {
      const { net: { H, vH, vM, active } } = seats[0], [l, r] = hips, ahead = 0.6; // rad by which the hips follow the pacemaker in a run
      back.on = H > 0;
      back.fired = 0;
      back.charge.fill(0.5);
      back.late.set(past);
      for (const a of [vH, vM, active]) a.fill(0);
      if (l < 0 || r < 0 || !own.byOrder) return;
      use(0);
      const keep = env.speed;
      env.speed = back.speed;
      if (hertz() > 0) life.phase = (atan2((qd[r] - qd[l]) / (2 * Math.PI * hertz()), q[l] - q[r]) - ahead + 4 * Math.PI) % (2 * Math.PI);
      env.speed = keep;
      use(life.flipWay < 0 ? 4 : 2);
    }
    function recall(t) { // before the flying brain thinks, as in listen
      const seat = life.flipWay < 0 ? 4 : 2, fired = nFired, { speed, turn, flip } = env;
      back.mine.set(charge);
      charge.set(back.charge);
      env.speed = back.speed;
      env.turn = back.turn;
      env.flip = 0;
      nFired = back.fired;
      [past, back.late] = [back.late, past];
      use(0);
      think(t);
      life.phase = (life.phase + 2 * Math.PI * hertz() * dt) % (2 * Math.PI);
      use(seat);
      [past, back.late] = [back.late, past];
      back.fired = nFired;
      nFired = fired;
      env.flip = flip;
      env.turn = turn;
      env.speed = speed;
      back.charge.set(charge);
      charge.set(back.mine);
    }
    const pace = () => sqrt(vel[3] * vel[3] + vel[5] * vel[5]);
    // Whether now is a good moment: it has listened long enough and the step is right, or the body stands.
    function ripe() {
      const { listen: least, window } = seats[ear.seat].own;
      if (ear.time < least - 1e-9) return false;
      if (hertz() === 0) return pace() < 0.2;
      if (!window) return true;
      const at = life.phase / (2 * Math.PI) % 0.5, wide = window[1] - window[0];
      return ((at - window[0]) % 0.5 + 0.5) % 0.5 <= wide;
    }
    function takeOver() {
      use(ear.seat);
      charge.set(ear.charge);
      past.set(ear.late);
      nFired = ear.fired;
      net.vM.fill(0);
      net.active.fill(0);
      ear.seat = 0;
    }
    function onFeet() {
      for (let s = 0; s < NS; s++) if (load[s] > 0) return true;
      return false;
    }

    // A jump, for a body with a brain for it; the longer env.jumpHold is true, the higher: life.charge goes to 1
    // in own.gather seconds. A walking body goes on walking while it is held, and the other brain listens. It takes
    // over after the release; in a standing body at once, to crouch. life.jump is "gathering", then "leaving" from
    // the takeover and the release on, "air", "landing", and for a second "landed" or "failed".
    const JUMP = { order: 1.6, hop: 0.03, longest: 4, calmWalking: 0.1, calmStanding: 0.5 }; // s
    let pressed = false, held = 0, standing = false; // held: seconds; life.held: the same as 0..1, the height that is ordered
    const inJump = () => life.jump !== null && ear.seat !== 3 && life.jump !== "landed" && life.jump !== "failed";
    const busy = () => life.jump !== null && life.jump !== "landed" && life.jump !== "failed";
    function hop() {
      const { own: how } = seats[3], dtTick = cfg.dtTick, press = env.jumpHold && !pressed;
      pressed = env.jumpHold;
      if (press && !busy() && !life.fell && !inHand() && !inFlip() && life.flip !== "slowing") {
        jumpIs("gathering");
        held = life.charge = life.held = life.high = 0;
        standing = pace() < 0.2;
        attend(3);
      }
      if (!life.jump) return;
      life.jumpTime += dtTick;
      if (life.jump === "landed" || life.jump === "failed") {
        if (life.jumpTime > 1) life.jump = null;
        return;
      }
      if (ear.seat === 3) { // not taken over yet
        if (life.fell || inHand()) {
          ear.seat = 0;
          env.jumpHold = false;
          life.jump = null;
          return;
        }
        if (env.jumpHold) held += dtTick;
        life.held = min(held / how.gather, 1);
        standing ||= hertz() === 0 && pace() < 0.2;
        if (!standing) life.charge = life.held;
        const now = standing ? ear.time >= how.listen - 1e-9 : !env.jumpHold && (ripe() || hertz() === 0 && ear.time >= how.listen - 1e-9);
        ear.time += dtTick;
        if (!now) return;
        if (standing) life.charge = 0; // it crouches from the beginning
        takeOver();
        life.jumps++;
        if (!standing) jumpIs("leaving");
      } else if (life.jump === "gathering") {
        if (env.jumpHold) held += dtTick;
        life.held = min(held / how.gather, 1);
        life.charge = min(life.charge + dtTick / how.gather, life.held);
        if (!env.jumpHold && life.charge >= life.held - 1e-9) jumpIs("leaving");
      }
      const onFoot = onFeet(), t = life.jumpTime;
      if (life.jump !== "gathering") {
        life.aloft = onFoot ? 0 : life.aloft + dtTick;
        if (life.jump === "leaving" && life.aloft > JUMP.hop) life.jump = "air";
        else if (life.jump === "air" && onFoot) life.jump = "landing";
        if (life.jump === "leaving" || life.jump === "air") life.high = max(life.high, clearance());
        life.standing = life.jump === "landing" && onFoot && high() > 0.9 * stand && rot[4] > 0.97 ? life.standing + dtTick : 0;
      }
      const calmed = life.standing > (standing ? JUMP.calmStanding : JUMP.calmWalking) - 1e-9;
      if (life.fell || inHand() || calmed || (life.jump !== "gathering" && t > JUMP.longest)) {
        jumpIs(calmed && !life.fell ? "landed" : "failed");
        if (life.jump === "landed") {
          life.jumpsLanded++;
          life.highest = max(life.highest, life.high);
        }
        env.jump = env.flip = 0;
        use(0);
        calm();
        return;
      }
      env.speed = env.turn = 0;
      env.jump = life.charge;
      env.flip = life.jump === "gathering" ? 1 : max(1 - t / JUMP.order, 0);
    }
    function jumpIs(what) {
      life.jump = what;
      life.jumpTime = life.aloft = life.standing = 0;
    }
    // How high the lowest point of the feet is above the ground below it.
    function clearance() {
      let least = Infinity;
      for (let c = 0; c < C; c++) {
        if (cSensor[c] < 0) continue;
        const i = cLink[c], w = 9 * i, k = 3 * i, n = 7 * c, x = spots[n + 1], y = spots[n + 2], z = spots[n + 3];
        const px = base[0] + pos[k] + rot[w] * x + rot[w + 1] * y + rot[w + 2] * z, pz = base[2] + pos[k + 2] + rot[w + 6] * x + rot[w + 7] * y + rot[w + 8] * z;
        least = min(least, base[1] + pos[k + 1] + rot[w + 3] * x + rot[w + 4] * y + rot[w + 5] * z - spots[n + 4] - heightAt(px, pz));
      }
      return max(least, 0);
    }

    // A flip, for a body with a brain for it: "slowing" until it stands still, then that brain takes over,
    // "ready" until it is well off the ground, "air", and "landing" from the first touch until it has stood
    // for half a second: then "landed", or "failed" if it fell or did not turn over in the air. Both are
    // kept for a second. A brain that listens (see above) flips out of the walk: then "slowing" lasts only until
    // the body is slow enough for it and the step is right.
    // In a run a body with a brain for it flips forwards instead: that one takes over in the run, is ordered nothing but
    // the flip, and gives the body back as soon as it is on its feet again, to the walking brain that has listened.
    // Which one it is goes by the ordered speed: from 1.5 m/s (FRONT.from beside the least pace of the front flip) on it runs up to
    // FRONT.order above that, otherwise it slows down to FRONT.back. The moment comes when its pace, without the ups and
    // downs of the steps, is right.
    const drift = [0, 0];
    const smooth = () => sqrt(drift[0] * drift[0] + drift[1] * drift[1]);
    const forwards = () => seats[4].net.H > 0 && (env.speed >= seats[4].own.slowest + FRONT.from || !seats[2].net.H && env.speed > 1);
    const FRONT = { from: -0.3, order: 0.4, enough: 0.2, back: 1.2, patience: 2.5,  soonest: 1, longest: 2.5, hop: 0.12, calm: 0.06, tall: 0.9, upright: 0.95, turn: 5.2, awake: 0.75 }; // s and shares
    const FLIP = { order: 1.6, hop: 0.09, soonest: 1.2, longest: 4, turn: 5.5 }; // s and rad
    const inFlip = () => life.flip === "ready" || life.flip === "air" || life.flip === "landing";
    function leap() {
      const before = life.flip;
      if (env.startFlip) {
        env.startFlip = false;
        const front = forwards();
        if (!life.fell && !inHand() && before !== "slowing" && !inFlip() && !busy() && (front || seats[2].net.H)) {
          begin("slowing");
          life.flipWay = front ? -1 : 1;
          if (front || seats[2].own.listen !== null) attend(front ? 4 : 2);
        }
      }
      if (!life.flip) return;
      life.flipTime += cfg.dtTick;
      const tall = high() > 0.9 * stand;
      let onFoot = false;
      for (let s = 0; s < NS; s++) if (load[s] > 0) onFoot = true;
      if (life.flip === "slowing") {
        if (life.fell || inHand() || life.flipTime > 5) {
          life.flip = null;
          ear.seat = 0;
        } else if (ear.seat === 4) {
          const { slowest, fastest, listen: least } = seats[4].own;
          env.speed = min(max(env.speed, slowest + FRONT.order), max(fastest, slowest + FRONT.order)); // it runs on, or a little faster
          ear.time += cfg.dtTick;
          if (smooth() >= slowest + FRONT.enough && ear.time > (least || 0) + cfg.dtTick - 1e-9 && ripe()) {
            takeOver();
            begin("ready");
            life.flips++;
          } else if (life.flipTime > FRONT.patience && seats[2].net.H) { // it does not get fast enough, uphill or with a load
            begin("slowing");
            life.flipWay = 1;
            ear.seat = 0;
            if (seats[2].own.listen !== null) attend(2);
          }
        } else if (ear.seat === 2) {
          const { fastest } = seats[2].own;
          const most = seats[4].net.H ? min(fastest, FRONT.back) : fastest; // not faster than it can, and never backwards
          env.speed = min(max(env.speed, 0), most);
          if ((seats[4].net.H ? smooth() : pace()) < most + 0.1 && ripe()) {
            takeOver();
            begin("ready");
            life.flips++;
          } else ear.time += cfg.dtTick;
        } else {
          life.standing = onFoot && tall && life.tilt < 0.2 && vel[3] * vel[3] + vel[5] * vel[5] < 0.04 ? life.standing + cfg.dtTick : 0;
          if (life.standing > 0.2) {
            begin("ready");
            life.flips++;
            use(2);
            calm();
          }
        }
      } else if (inFlip()) {
        const t = life.flipTime - cfg.dtTick, front = life.flipWay < 0;
        life.aloft = onFoot ? 0 : life.aloft + cfg.dtTick;
        if (life.flip === "ready" && life.aloft > (front ? FRONT.hop : FLIP.hop)) life.flip = "air";
        else if (life.flip === "air" && onFoot && (!front || life.over)) life.flip = "landing";
        life.turned += life.flipWay * cfg.dtTick * (vel[0] * rot[2] + vel[1] * rot[5] + vel[2] * rot[8]);
        if (!onFoot && rot[4] < -0.7) life.over = true;
        if (front) {
          back.speed = env.speed;
          back.turn = env.turn;
          if (!back.on && life.over && t > FRONT.awake && rot[4] > 0.5) awaken();
          life.standing = t > FRONT.soonest && back.on && high() > FRONT.tall * stand && rot[4] > FRONT.upright && !inHand() && onFoot ? life.standing + cfg.dtTick : 0;
        } else life.standing = t > FLIP.soonest && tall && rot[4] > 0.98 && !inHand() ? life.standing + cfg.dtTick : 0;
        const calmed = life.standing > (front ? FRONT.calm - 1e-9 : 0.49);
        if (life.fell || calmed || t > (front ? FRONT.longest : FLIP.longest)) {
          const landed = !life.fell && calmed && life.over && life.turned > (front ? FRONT.turn : FLIP.turn);
          begin(landed ? "landed" : "failed");
          if (landed) life.flipsLanded++;
          use(0);
          if (back.on && !life.fell) { // it has listened and goes on with its thoughts as they are
            charge.set(back.charge);
            past.set(back.late);
            nFired = back.fired;
            net.vM.fill(0);
            net.active.fill(0);
          } else calm();
          back.on = false;
        }
      } else if (life.flipTime > 1) life.flip = null;
      env.flip = inFlip() ? max(1 - life.flipTime / FLIP.order, 0) : 0;
      if (inFlip() || (life.flip === "slowing" && ear.seat === 0)) env.speed = env.turn = 0;
    }
    function begin(what) {
      life.flip = what;
      life.flipTime = life.aloft = life.turned = life.standing = 0;
      life.over = false;
    }

    /* Learning while it lives. The synapses of the two neurons that carry the ordered speed grow while the
       body feels that it moves slower than ordered, and shrink while it is too fast, each in step with how
       much its neuron fires: change = rate x felt error x activity x weight. So it learns to keep its speed
       with a load, uphill or with weak muscles. It learns nothing during a start, a new order, a flip or a
       fall, and a fall undoes part of what was learned, because more push is what often leads to it. */
    const HABIT = { rate: 0.17, fade: 0.003, most: 0.7, every: 0.5, smooth: 1, warm: 3, slowest: 0.3, undo: 0.6, sore: 4 };
    const habit = { gain: [0, 0], born: null, error: 0, resting: 0, ordered: 0, sum: 0, n: 0, mean: 0, seconds: 0,
                    normal: null, places: [], now: 0, nextId: 1, checking: false, event: null };
    /* One memory per situation. From its own hidden spikes the body foresees how each joint should feel, as it
       does on plain ground (habit.normal, see rehearse below). The lasting differences tell one situation from
       another: if they fit a known one better than the present one, that memory takes over; if they are steady
       and fit none, a new memory opens. The first memory is plain ground. The brain has no names for them. */
    const PLACE = { near: 2.3, steady: 0.9, better: 0.4, sure: 1, follow: 0.03, quick: 0.4, slow: 0.2, first: 8, most: 12 };
    const NA = cfg.angles.length, surprise = new Float64Array(NA), quick = new Float64Array(NA), slow = new Float64Array(NA);
    const before = []; // the gains of the last seconds, because a change is noticed late
    let trace = new Float64Array(0), looks = 0, doubt = 0;
    const place = (id, gain = [0, 0], feel = new Float64Array(NA), rest = {}) => ({ name: "", seconds: 0, visits: 1, ...rest, id, gain: [...gain], feel: Float64Array.from(feel) });
    const apart = (a, b) => {
      let sum = 0;
      for (let n = 0; n < NA; n++) sum += ((a[n] - b[n]) / habit.normal.noise[n]) ** 2;
      return sqrt(sum / NA);
    };
    // A fading count of the spikes of each hidden neuron, and a 1 at the end.
    function remember(trace) {
      const { H, hidSpk } = net;
      for (let j = 0; j < H; j++) {
        let count = 0;
        for (let t = 0; t < T; t++) count += hidSpk[t * H + j];
        trace[j] = trace[j] * FADE + count;
      }
      trace[H] = 1;
    }
    function compare() { // in every tick: foreseen minus felt
      const { weights } = habit.normal, { H } = net;
      if (trace.length !== H + 1) trace = new Float64Array(H + 1);
      remember(trace);
      for (let j = 0; j <= H; j++) {
        const x = trace[j];
        if (x) for (let n = 0, w = j * NA; n < NA; n++) surprise[n] += x * weights[w + n];
      }
      for (let n = 0; n < NA; n++) surprise[n] -= sense[cfg.angles[n].plus];
    }
    function lookAround() { // every half second
      const { places } = habit;
      for (let n = 0; n < NA; n++) {
        const x = surprise[n] / habit.n;
        quick[n] += PLACE.quick * (x - quick[n]);
        slow[n] += PLACE.slow * (x - slow[n]);
      }
      places[habit.now].gain = [...habit.gain];
      places[habit.now].seconds += HABIT.every;
      before.push([...habit.gain]);
      if (before.length > 9) before.shift();
      if (++looks < PLACE.first) return;
      const here = apart(quick, places[habit.now].feel), steady = apart(quick, slow) < PLACE.steady;
      let best = 0, least = Infinity;
      places.forEach((p, n) => { const d = apart(quick, p.feel); if (d < least) { least = d; best = n; } });
      const unknown = least > PLACE.near, stay = !unknown && (best === habit.now || here - least < PLACE.better);
      habit.checking = !stay;
      if (stay || !steady) {
        if (steady && best === habit.now && !unknown && best > 0) places[best].feel.forEach((v, n, a) => { a[n] += PLACE.follow * (quick[n] - v); });
        doubt = 0;
        return;
      }
      doubt += HABIT.every;
      if (doubt < PLACE.sure) return;
      places[habit.now].gain = before[0]; // what it had before the change
      if (unknown) { // go on from the present gains; if all are taken, the least used one goes
        best = places.length;
        if (best >= PLACE.most) best = places.reduce((a, p, n) => (n > 0 && n !== habit.now && (a < 0 || p.seconds < places[a].seconds) ? n : a), -1);
        places[best] = place(habit.nextId++, habit.gain, quick);
      } else places[best].visits++;
      habit.now = best;
      habit.checking = false;
      habit.event = { type: unknown ? "new" : "recognised", id: places[best].id, time: life.time };
      doubt = before.length = 0;
      teach(...places[best].gain);
    }
    // Called with a new brain, and with what it had learned before, if anything.
    function raise(gain = [0, 0]) {
      const { H, wIn } = seats[0].net, o = cfg.at.order;
      habit.born = cfg.commands && own.byOrder ? wIn.slice(o * H, (o + 2) * H) : null;
      unlearn();
      if (gain.length) habit.places[0].gain = [...gain]; // saved before there were memories
      else {
        habit.places = gain.memories.map(m => place(m.id, m.gain, m.feel, m));
        habit.now = max(habit.places.findIndex(m => m.id === gain.current), 0);
        habit.nextId = 1 + Math.max(...habit.places.map(m => m.id));
      }
      teach(...habit.places[habit.now].gain);
      if (gain.delay) unled(gain.delay / cfg.dtTick);
    }
    function unlearn() {
      unled();
      habit.seconds = habit.error = habit.now = 0;
      habit.places = [place(0)];
      habit.nextId = 1;
      habit.event = null;
      pause(HABIT.warm);
      teach(0, 0);
    }
    function teach(a, b) {
      const { gain, born } = habit;
      gain[0] = gain[1] = 0;
      if (!born) return;
      const { H, wIn } = seats[0].net, at = cfg.at.order * H;
      gain[0] = min(max(a, -HABIT.most), HABIT.most);
      gain[1] = min(max(b, -HABIT.most), HABIT.most);
      for (let i = 0; i < 2; i++) {
        const g = Math.exp(gain[i]);
        for (let j = i * H; j < (i + 1) * H; j++) wIn[at + j] = g === 1 ? born[j] : born[j] * g;
      }
    }
    function pause(seconds) {
      habit.resting = max(habit.resting, seconds);
      habit.sum = habit.n = habit.mean = 0;
      surprise.fill(0);
      trace.fill(0);
      looks = doubt = before.length = 0;
      habit.checking = false;
    }
    // After each tick. The felt speed is what the drift neurons get, late nerves included.
    function practise(wasUp) {
      const { gain } = habit, ordered = env.speed, dt = cfg.dtTick;
      if (life.fell || inHand() || inFlip() || life.flip === "slowing" || inJump()) {
        if (wasUp && life.fell && env.learning) {
          teach(gain[0] * (1 - HABIT.undo), gain[1] * (1 - HABIT.undo));
          habit.places[habit.now].gain = [...gain];
        }
        pause(HABIT.sore);
        habit.ordered = ordered;
        return;
      }
      const off = ordered - sense[4] * own.scale.drift;
      habit.error += (off - habit.error) * dt / 2;
      if (abs(ordered - habit.ordered) > 0.05) {
        habit.ordered = ordered;
        pause(HABIT.warm);
      }
      if (habit.resting > 0) {
        habit.resting -= dt;
        return;
      }
      if (!env.learning || env.numb || abs(ordered) < HABIT.slowest) return;
      habit.sum += off;
      habit.seconds += dt;
      if (habit.normal) compare();
      if (++habit.n * dt < HABIT.every - 1e-9) return;
      habit.mean += (1 - Math.exp(-HABIT.every / HABIT.smooth)) * (habit.sum / habit.n - habit.mean);
      const present = habit.now;
      if (habit.normal) lookAround();
      surprise.fill(0);
      habit.sum = habit.n = 0;
      if (habit.now !== present) return void (habit.mean = 0);
      const o = cfg.at.order, step = HABIT.every * HABIT.rate * habit.mean * Math.sign(ordered) / max(abs(ordered), 0.5), keep = 1 - HABIT.every * HABIT.fade;
      teach(keep * gain[0] + step * min(max(sense[o], 0), 1), keep * gain[1] + step * min(max(sense[o + 1], 0), 1));
    }

    // One tick: sense, think and move T times. A fallen body goes limp and stays in the world.
    function tick(silent) {
      if (seats[4].net.H) for (let r = 0; r < 2; r++) drift[r] += (vel[3 + 2 * r] - drift[r]) * cfg.dtTick / 0.25; // m/s, over a quarter of a second
      if (seats[2].net.H || seats[4].net.H) leap();
      if (seats[3].net.H) hop();
      if (life.fell && seats[1].net.H) lie();
      if (obs.n > 0) carryOn();
      const alive = !life.fell || life.rising, tone = alive ? 1 : max(1 - life.down / 0.3, 0.03), wasUp = !life.fell;
      let spikes = 0, effort = 0;
      if (eyes && env.eyes && alive && steps % (eyes.every * T) === 0) look();
      life.pushed = false;
      if (!life.fell && env.pushes > 0 && life.time >= nextPush) {
        const angle = 2 * Math.PI * random(), size = env.pushes * between(cfg.pushSize);
        shove(size * cos(angle), 0, size * sin(angle));
        nextPush += between(env.pushGap);
      }
      // only the walking brain of a body on its feet, and nothing of what was before a fall, a flip or a jump counts on
      const guided = (fore.watch || fore.model && (env.learning || fore.ticks > 0)) && !life.fell && net === seats[0].net && !env.numb;
      if (!guided) fore.count = 0;
      for (let t = 0; t < T; t++) {
        if (alive && !silent) {
          if (ear.seat) listen(t);
          if (back.on) recall(t);
          fore.on = guided;
          spikes += think(t);
          fore.on = false;
          for (let n = 0; n < NM; n++) {
            const m = cfg.muscles[n];
            drive[n] = pooled(m.plus) - pooled(m.minus);
            aim(m.link, drive[n] + noise[n]);
          }
          life.phase = (life.phase + 2 * Math.PI * hertz() * dt) % (2 * Math.PI);
          if (!life.rising) life.facing += env.turn * dt;
        }
        move(tone);
        effort += work;
        if (calmness.on) watch();
      }
      if (life.fell) life.down += cfg.dtTick;
      if (!alive && !seats[1].net.H) return;
      life.time = steps * dt;
      life.spikes += spikes;
      life.tickSpikes = spikes;
      life.base = cfg.baseCost * cfg.dtTick;
      life.spikeCost = env.spikeCost * spikes;
      life.effort = cfg.effortCost * effort * dt / weight;
      life.spent += life.spikeCost + life.effort;
      // a body that takes orders counts its way in the ordered direction; the others how far their feet got
      if (own.byOrder) life.distance += (vel[3] * cos(life.facing) + vel[5] * sin(life.facing)) * cfg.dtTick;
      else life.distance = feetX() - startX;
      life.tilt = atan2(sqrt(rot[1] * rot[1] + rot[7] * rot[7]), rot[4]);
      if (life.fell) return void (habit.born && practise(wasUp));
      life.stretch = life.distance - life.stretchStart;
      life.longest = max(life.longest, life.stretch);
      life.fell = !inHand() && hasFallen(); // held up or pressed down is not fallen
      if (life.fell) {
        life.falls++;
        life.down = 0;
        kicked.length = 0;
      }
      if (habit.born && !silent) practise(wasUp);
      while (kicked.length && !life.fell && life.time >= kicked[0] + 3) {
        kicked.shift();
        life.kicks++;
      }
    }

    // A whole life of the loaded brain; writes seconds, metres, spikes, cost, fell, slip, jerk and shaking
    // to out[at..].
    function live(seed, { spikeCost, assist, pushes: strength, pushGap = cfg.pushGap, lifeTime = cfg.maxTime, tumble = 0 }, world, out, at) {
      env.spikeCost = spikeCost;
      env.assist = assist;
      env.pushes = strength;
      env.pushGap = pushGap;
      setWorld(world, seed);
      setFloor(world.floorTilt);
      calmness.on = true;
      env.speed = own.byOrder ? cfg.lessonSpeed : 0;
      reset(seed);
      if (tumble > 0 && random() < cfg.tumbles) tip(2 * Math.PI * random(), tumble * 0.44, tumble);
      while (!life.fell && life.time < lifeTime - 1e-9) tick(false);
      out[at] = life.time;
      out[at + 1] = life.distance;
      out[at + 2] = life.spikes;
      out[at + 3] = life.spent;
      out[at + 4] = life.fell ? 1 : 0;
      out[at + 5] = slip;
      out[at + 6] = calmness.jerk;
      out[at + 7] = calmness.shake;
    }

    return { fore, forwards, loadHalf, loadWhole, tip, reset, calm, tick, live, habit, raise, unlearn, teach, remember, push, grab, hand, shove, setFloor, pose, aim, move, hasFallen, env, life, push0,
             get net() { return net; }, get own() { return own; }, use, forget,
             base, quat, rot, pos, mid, mass, totalMass, q, qd, vel, target, torque, force, load, rest, inSpk, charge, sense, drive, noise,
             tune, hertz, fired: () => nFired, setFired: n => { nFired = n; }, effort: () => work, slip: () => slip, obs, knock, sight, look, addObstacle, moveObstacle, removeObstacle, resettle, strew, setCargo, setWorld, setLand, cargo: () => cargo, pack, spots, touching: () => touching, heightAt, high, jumpGather: () => seats[3].own.gather, inJump, clearance, ear, onMap: () => land !== null, slopeAt: (x, z) => { heightAt(x, z); return [slope[0] - env.nx / env.ny, slope[1]]; }, calmness, retime: () => { startX = feetX(); } };
  }

  /* ---------------------------------------------------------------- the bodies */

  const bodies = {};
  for (const plan of PLANS) bodies[plan.key] = compile(plan);
  // every brain of a body that the page ships, the gradient-trained ones included
  const startsOf = key => { // docs/human-brain.js and its like come beside the evolved ones
    const athlete = window[`${key.toUpperCase()}_BRAIN`];
    return { ...(athlete && { athlete }), ...brainsOf(key) };
  };
  const brainsOf = key => window.BODY_DATA?.bodies?.[key]?.brains || {};
  // The tables of a body, for other limb sizes or another trunk too; the last few are kept.
  const others = new Map();
  const body = (key, shape, params) => {
    if (!Object.hasOwn(bodies, key)) throw new Error(`unknown body: ${key}`);
    const full = shapeOf(shape), sizes = Object.values(full), usual = sizes.every(v => v === 1), trunk = trunkOf(key, params), sees = withEyes(params), name = `${key} ${sizes} ${trunk} ${sees}`;
    if (usual && !trunk && !sees) return bodies[key];
    const plan = PLANS.find(p => p.key === key), made = others.get(name) || compile(trunk ? TRUNKS[trunk](plan) : plan, usual ? null : full, trunk, sees);
    others.delete(name); // the newest one goes to the end
    others.set(name, made);
    if (others.size > 40) others.delete(others.keys().next().value);
    return made;
  };

  // Which entry is the mirror image of which: for links, senses and directions of the muscles.
  function mirrorOf(names) {
    return names.map(name => {
      const twin = name.replace(/^(left|right)/, side => (side === "left" ? "right" : "left"));
      return Math.max(names.indexOf(twin), 0);
    });
  }

  // The raw world described at the top of this file.
  function world(key, { seed = 1, shape, params } = {}) {
    const cfg = body(key, shape, params), e = makeEngine(cfg), { q, qd, base, quat, vel, rot, load, env } = e;
    const nJ = cfg.links.length - 1, nS = cfg.sensors.length, nM = cfg.muscles.length;
    const w = {
      engine: e, cfg, env, dt: cfg.dtTick, position: base,
      nTargets: nM, nJoints: nJ, nObs: 14 + 2 * nJ + nS, nState: 13 + 2 * nJ,
      targetNames: cfg.muscles.map(m => cfg.links[m.link].name), targetLinks: cfg.muscles.map(m => m.link),
      jointNames: cfg.links.slice(1).map(l => l.name), linkNames: cfg.links.map(l => l.name),
      sensorNames: cfg.sensors.map(s => s.name), inputNames: cfg.inputNames, wayNames: cfg.motorNames,
      // a bend sideways of a joint on the midline changes sign in the mirror
      mirror: { linkSigns: cfg.links.map(l => (l.side === 0 && l.axis !== 2 ? -1 : 1)), links: mirrorOf(cfg.links.map(l => l.name)), senses: mirrorOf(cfg.inputNames), ways: mirrorOf(cfg.motorNames) },
      reset(n) { e.reset(n); },
      substep(targets) {
        for (let n = 0; n < nM; n++) e.aim(cfg.muscles[n].link, targets[n]);
        e.move(1);
      },
      step(targets) { for (let t = 0; t < cfg.T; t++) w.substep(targets); },
      observe(out) {
        e.pose();
        for (let r = 0; r < 4; r++) out[r] = quat[r];
        for (let r = 0; r < 3; r++) {
          out[4 + r] = rot[3 + r];
          out[7 + r] = rot[r] * vel[3] + rot[3 + r] * vel[4] + rot[6 + r] * vel[5];
          out[10 + r] = rot[r] * vel[0] + rot[3 + r] * vel[1] + rot[6 + r] * vel[2];
        }
        out[13] = e.onMap() ? e.high() : base[0] * env.nx + base[1] * env.ny - env.level;
        for (let j = 0; j < nJ; j++) {
          out[14 + j] = q[j + 1];
          out[14 + nJ + j] = qd[j + 1];
        }
        for (let s = 0; s < nS; s++) out[14 + 2 * nJ + s] = load[s];
        return out;
      },
      getState(out) {
        for (let r = 0; r < 3; r++) out[r] = base[r];
        for (let r = 0; r < 4; r++) out[3 + r] = quat[r];
        for (let r = 0; r < 6; r++) out[7 + r] = vel[r];
        for (let j = 0; j < nJ; j++) {
          out[13 + j] = q[j + 1];
          out[13 + nJ + j] = qd[j + 1];
        }
        return out;
      },
      setState(from) {
        for (let r = 0; r < 3; r++) base[r] = from[r];
        for (let r = 0; r < 4; r++) quat[r] = from[3 + r];
        for (let r = 0; r < 6; r++) vel[r] = from[7 + r];
        for (let j = 0; j < nJ; j++) {
          q[j + 1] = from[13 + j];
          qd[j + 1] = from[13 + nJ + j];
        }
        e.pose();
      },
      // a generated map in the terms of BodySim.mapOf, or null; w.reset starts on its level spot
      setMap(map) { const m = mapOf(map); e.setLand(m && groundOf(m)); },
      push: e.push,
      tip: e.tip,
      kick([x, y, z], strength) { const n = strength * cfg.kickSize / (Math.hypot(x, y, z) || 1); e.shove(x * n, y * n, z * n); },
      fallen: e.hasFallen,
      get effort() { return e.effort(); },
      // the page's own spiking brain in this world
      load(brain) { loadBrains(e, cfg, brain); },
      tick() { e.tick(false); },
    };
    w.reset(seed);
    return w;
  }

  /* ---------------------------------------------------------------- evolution */

  // The genetic algorithm of the sonar mode, with crossover by whole neurons.
  const TH_MIN = 0.3;
  const N_ELITE = 3, K_TOUR = 3, CROSSED = 0.75;
  // step sizes are in units of each field's spread among random brains
  // a finely trained brain needs far smaller steps than a random one: [first, smallest, largest]
  const SIGMAS = { random: [1, 0.3, 3], evolution: [1, 0.3, 3], gradient: [0.1, 0.02, 1] }, MUTATED = 0.06, JUMPED = 0.003, JUMP = 5;
  const N_TEST = 64, N_WORLD_TEST = 24, TEST_EVERY = 5, MAX_WORLD_TESTS = 8;
  const POP_MIN = N_ELITE + 2, POP_MAX = 1000;
  const MAX_HISTORY = 4000, MAX_MILESTONES = 40, MAX_FAMILIES = 12;
  const EARLY_MILESTONES = [1, 2, 5, 10, 20, 50];
  // Lessons: while the best tenth of a generation walks further than SUPPORT_LESSON metres and falls in
  // less than the first share of KICK_LESSON, the support fades; above the second share it comes back. Without support, and past
  // KICKS_FROM metres, every life has kicks from random directions, which get stronger while the best
  // tenth falls in less than the first share of its lives and weaker above the second.
  const SUPPORT_LESSON = 4, SUPPORT_STEP = 0.01;
  const KICKS_FROM = 6, KICK_LESSON = [0.25, 0.5], KICK_STEP = 0.02, KICK_FIRST = 0.1, KICKS_TRAINED = 0.3, KICK_TOP = 0.8, KICK_GAP = [2.5, 5];
  const LIVES = 2, LIVES_KICKED = 5; // per brain and generation
  const STRIDE = 8; // numbers per life: seconds, metres, spikes, cost, fell, metres slipped, jerk, shaking

  // How the genome of a body's brain is laid out: [field, length, mean and spread of a random brain].
  // Only the left half of the brain is stored; the right half is its mirror image.
  const layouts = {};
  // The body's settings with the size and the constants of the brains that are to be evolved.
  function shaped(cfg, origin) {
    if (origin === "random") return { ...cfg, ...cfg.evolve, sigmas: SIGMAS.random, heritage: {} };
    const { params, skills, commandRange } = origin, trained = origin.trained || origin.method === "gradient";
    if (!origin.mirrored) throw new Error("only mirrored brains can evolve here");
    return { ...cfg, sigmas: SIGMAS[trained ? "gradient" : "evolution"], nHidden: origin.nHidden || cfg.nHidden, motorPool: origin.motorPool || 1,
             heritage: Object.fromEntries(Object.entries({ params, skills, commandRange, trained }).filter(([, v]) => v)) };
  }

  function layoutOf(cfg) {
    return (layouts[`${cfg.key} ${cfg.nHidden} ${cfg.motorPool}`] ||= (() => {
      const H = cfg.nHidden, half = H / 2, nM = (cfg.nMidWays + cfg.nSideWays) * cfg.motorPool;
      const fields = [
        ["w_in", cfg.nIn * half, 0, 0.6],
        ["w_rec", H * half, 0, 1.2 / Math.sqrt(H)],
        ["w_out", H * nM, 0, 1.5 / Math.sqrt(H)],
        ["bias_h", half, 0.15, 0.15],
        ["th_h", half, 1, 0.2],
        ["bias_m", nM, 0.1, 0.15],
        ["th_m", nM, 1, 0.2],
        ["freq", 1, 0, 1],
      ];
      const start = {};
      let size = 0;
      for (const [name, len] of fields) {
        start[name] = size;
        size += len;
      }
      // the genes of one neuron: its incoming weights, bias and threshold
      const blocks = [[start.freq]];
      const column = (name, rows, width, j) => Array.from({ length: rows }, (_, i) => start[name] + i * width + j);
      for (let j = 0; j < half; j++) {
        blocks.push([...column("w_in", cfg.nIn, half, j), ...column("w_rec", H, half, j), start.bias_h + j, start.th_h + j]);
      }
      for (let j = 0; j < nM; j++) blocks.push([...column("w_out", H, nM, j), start.bias_m + j, start.th_m + j]);
      return { fields, size, blocks: blocks.map(b => Int32Array.from(b)) };
    })());
  }

  /* The maps and their settings: [least, usual, most]. */
  const MAPS = {
    mountain: { steepness: [-35, 18, 35], size: [10, 30, 60], roughness: [0, 0.4, 1], rocks: [0, 0.3, 1], path: [0, 0.5, 1] },
    wild: { height: [0.05, 0.25, 0.6], width: [0.3, 2, 5], ditches: [0, 0.4, 1], rocks: [0, 0.3, 1], slope: [-20, 0, 20] },
  };
  // The numbers of the formula from the settings of a map; rounded to 32-bit floats, the same for every copy.
  function groundOf(map) {
    const s = {}, kind = MAPS[map.map];
    for (const key in kind) s[key] = Math.min(Math.max(map[key] ?? kind[key][1], kind[key][0]), kind[key][2]);
    const tan = degrees => Math.tan(degrees * Math.PI / 180), m = { f1: 1, a1: 0, f2: 1, a2: 0, edge: 0, f3: 1, a3: 0, f4: 1, a4: 0, f5: 1, ditch: 0, ditchW: 1,
      f6: 1, rocks: 0, rockH: 0, climb: 0, ledge: 0, ledgeH: 1, face: 1, way: 0, wayF: 1, wayA: 0, wayW: 1, wayK: 1 };
    if (map.map === "mountain") {
      const steep = Math.abs(tan(s.steepness)), side = 0.15 + steep; // the ridges are as steep as the climb
      Object.assign(m, { climb: tan(s.steepness), f1: 2 / s.size, a1: 0.45 * side * s.size, f2: 3.4 / s.size, a2: 0.4 * side * s.size, edge: 0.06,
        ledge: 0.75, ledgeH: 0.6 + 0.04 * s.size, face: 1.4, f3: 1 / 1.3, a3: 0.5 * s.roughness, f4: 1 / 0.45, a4: 0.14 * s.roughness,
        f6: 1 / 0.9, rocks: 0.7 * s.rocks * 256, rockH: 0.9, way: s.path, wayF: 1.6 / s.size, wayA: 0.5 * s.size, wayW: 0.25 * s.size, wayK: 1.6 });
    } else {
      const high = Math.min(s.height, 0.45 * s.width); // narrow bumps cannot be high
      Object.assign(m, { climb: tan(s.slope), f1: 1 / s.width, a1: 1.2 * high, f2: 1.9 / s.width, a2: 0.7 * high,
        ledge: 0.5, ledgeH: 0.6 * high, face: 2.5, f3: 1 / 0.6, a3: 0.25 * Math.min(high, 0.25), f4: 1 / 0.22, a4: 0.08 * Math.min(high, 0.25),
        f5: 0.22, ditch: 0.5 * s.ditches * (0.3 + 0.7 * s.height / 0.6), ditchW: 0.09, f6: 1 / 0.8, rocks: 0.7 * s.rocks * 256, rockH: 0.8 });
    }
    for (const key in m) m[key] = Math.fround(m[key]);
    m.seed = map.seed ?? null;
    return m;
  }
  // A map as { map, seed, ...settings } from such an object, a name ("wild") or the short text of one; null for "flat".
  // Without a seed it is a new map in every life. Seeds below 2^31 are for the page and for training, those above for tests.
  function mapOf(map) {
    const [name, seed, ...values] = typeof map === "string" ? map.trim().split(":") : [map?.map, map?.seed];
    if (!name || name === "flat") return null;
    if (!Object.hasOwn(MAPS, name)) throw new Error(`unknown map: ${name}`);
    const known = seed !== undefined && seed !== null && seed !== "" && Number.isFinite(Number(seed)), out = { map: name, seed: known ? Number(seed) >>> 0 : null };
    Object.entries(MAPS[name]).forEach(([key, [low, usual, high]], n) => {
      const given = typeof map === "string" ? values[n] : map[key], v = given === undefined || given === "" ? usual : Number(given);
      out[key] = Number.isFinite(v) ? Math.min(Math.max(v, low), high) : usual;
    });
    return out;
  }
  const mapText = map => {
    const m = mapOf(map);
    return m ? [m.map, m.seed ?? "", ...Object.keys(MAPS[m.map]).map(k => +m[k].toFixed(3))].join(":") : "flat";
  };
  const newSeed = () => Math.floor(Math.random() * 1e6);

  // What a world is made of: [smallest, neutral, largest]. Bumps, load and so on as in BodySim.settings;
  // gravity in m/s2, floorTilt in radians, obstacles from none to many.
  const WORLD = {
    gravity: [1, COMMON.gravity, 25], friction: [0.1, 1, 1.5], cargo: [0, 0, 20], wind: [-80, 0, 80], strength: [0.5, 1, 1.5],
    sag: [0, 0, 0.2], terrain: [0, 0, 1], floorTilt: [-0.2, 0, 0.2], obstacles: [0, 0, 4],
    tall: [0.5, 1, 1.7], stairs: [0, 0, 0.25], // height of the obstacles against the usual ones; metres per step of the stairs
  };
  const WORDS = { gravity: "gravity", friction: "grip", cargo: "load", wind: "wind", strength: "strength", sag: "slow nerves",
                  terrain: "bumps", floorTilt: "slope", obstacles: "obstacles", tall: "obstacle height", stairs: "stairs" };
  // The page may say load for cargo and clutter for obstacles, as in BodySim.
  function fullWorld(w = {}) {
    const out = {};
    for (const [key, [low, usual, high]] of Object.entries(WORLD)) {
      const v = Number(w[key] ?? w[{ cargo: "load", obstacles: "clutter" }[key]] ?? usual);
      out[key] = Number.isFinite(v) ? Math.min(Math.max(v, low), high) : usual;
    }
    const map = mapOf(w.map);
    if (map) { out.map = map; out.ground = groundOf(map); }
    return out;
  }
  function nameWorld(w) {
    if (w?.name) return String(w.name);
    const full = fullWorld(w), odd = Object.keys(WORLD).filter(k => full[k] !== WORLD[k][1]);
    const words = odd.map(k => `${WORDS[k]} ${Number(full[k].toFixed(2))}`);
    if (full.map) words.unshift({ mountain: "Mountain", wild: "Wild land" }[full.map.map]);
    return words.length ? words.join(", ") : "Normal";
  }

  function workerMain(engine, { size, H, K, STRIDE, params }) {
    engine.tune(params);
    self.onmessage = ({ data: { genomes, nGenomes, seeds, rules, worlds, which } }) => {
      const n = seeds.length, out = new Float64Array(nGenomes * n * STRIDE);
      for (let g = 0; g < nGenomes; g++) {
        engine.loadHalf(genomes, g * size, H, K);
        for (let a = 0; a < n; a++) engine.live(seeds[a], rules, worlds[which[a]], out, (g * n + a) * STRIDE);
      }
      self.postMessage({ out }, [out.buffer]);
    };
    self.postMessage({ ready: true });
  }

  // Shares jobs (genomes x lives) between workers, or runs them in short slices on the main
  // thread if workers cannot start.
  class Pool {
    constructor(cfg, onError, size) {
      this.cfg = cfg;
      this.genome = layoutOf(cfg).size;
      this.onError = onError;
      this.queue = [];
      this.workers = [];
      this.local = null;
      this.timer = 0;
      this.size = size || Math.min(Math.max((navigator.hardwareConcurrency || 4) - 2, 1), 8);
      try {
        const spec = { size: this.genome, H: cfg.nHidden, K: cfg.motorPool, STRIDE, params: cfg.heritage.params };
        const source = `"use strict";(${workerMain})((${makeEngine})(${JSON.stringify(cfg)}), ${JSON.stringify(spec)});`;
        this.url = URL.createObjectURL(new Blob([source], { type: "text/javascript" }));
        for (let i = 0; i < this.size; i++) this.addWorker();
        this.startup = setTimeout(() => {
          for (const w of [...this.workers]) if (!w.ready) this.lose(w);
        }, 15000);
      } catch (err) {
        for (const w of [...this.workers]) this.lose(w);
        if (!this.local) this.runLocally();
      }
    }

    addWorker() {
      const w = { thread: new Worker(this.url), ready: false, task: null };
      this.workers.push(w);
      w.thread.onmessage = ({ data }) => {
        if (data.ready) w.ready = true;
        else {
          const { task } = w;
          w.task = null;
          this.finish(task, data.out);
        }
        this.dispatch();
      };
      w.thread.onerror = event => {
        event.preventDefault?.();
        this.lose(w);
      };
    }

    // A dead worker's task goes back to the queue; with no worker left the main thread takes over.
    lose(w) {
      const i = this.workers.indexOf(w);
      if (i < 0) return;
      this.workers.splice(i, 1);
      w.thread.terminate();
      if (w.task && !w.task.job.cancelled) this.queue.unshift(w.task);
      w.task = null;
      if (this.workers.length) this.dispatch();
      else this.runLocally();
    }

    // Calls done(out): STRIDE numbers for every genome in every life.
    // which[a] is the index of the world of life a.
    submit({ genomes, nGenomes, seeds, rules, worlds, which, done }) {
      const nLives = seeds.length;
      const job = { genomes, seeds, rules, worlds, which, nGenomes, nLives, done, cancelled: false,
                    out: new Float64Array(nGenomes * nLives * STRIDE), left: nGenomes * nLives };
      // a population is split by genome, a single brain by life
      const perG = Math.ceil(nGenomes / (this.size * 5));
      const perA = nGenomes > 1 ? nLives : Math.ceil(nLives / this.size);
      for (let g = 0; g < nGenomes; g += perG) {
        for (let a = 0; a < nLives; a += perA) {
          this.queue.push({ job, g, a, nG: Math.min(perG, nGenomes - g), nA: Math.min(perA, nLives - a) });
        }
      }
      this.dispatch();
      return job;
    }

    cancel(job) {
      job.cancelled = true;
      this.queue = this.queue.filter(task => task.job !== job);
    }

    dispatch() {
      if (this.workers.length === 0) {
        if (this.local && !this.timer && (this.queue.length || this.local.task)) {
          this.timer = setTimeout(() => this.slice(), 0);
        }
        return;
      }
      for (const w of this.workers) {
        if (!w.ready || w.task) continue;
        const task = this.queue.shift();
        if (!task) return;
        const { job, g, a, nG, nA } = task;
        const genomes = job.genomes.slice(g * this.genome, (g + nG) * this.genome);
        w.task = task;
        w.thread.postMessage({ genomes, nGenomes: nG, seeds: job.seeds.slice(a, a + nA),
                               rules: job.rules, worlds: job.worlds, which: job.which.slice(a, a + nA) }, [genomes.buffer]);
      }
    }

    finish({ job, g, a, nG, nA }, out) {
      if (job.cancelled) return;
      for (let i = 0; i < nG; i++) {
        job.out.set(out.subarray(i * nA * STRIDE, (i + 1) * nA * STRIDE), ((g + i) * job.nLives + a) * STRIDE);
      }
      job.left -= nG * nA;
      if (job.left === 0) job.done(job.out);
    }

    runLocally() {
      this.local = { engine: makeEngine(this.cfg), task: null, at: 0, out: null };
      this.local.engine.tune(this.cfg.heritage.params);
      this.onError("Web workers are not available; training continues more slowly in the page.");
      this.dispatch();
    }

    slice() {
      const { local } = this, { engine } = local, stop = performance.now() + 10;
      this.timer = 0;
      do {
        if (!local.task || local.task.job.cancelled) {
          local.task = this.queue.shift();
          if (!local.task) return;
          local.at = 0;
          local.out = new Float64Array(local.task.nG * local.task.nA * STRIDE);
        }
        const { task, at } = local, { job, nG, nA } = task;
        engine.loadHalf(job.genomes, (task.g + Math.floor(at / nA)) * this.genome, this.cfg.nHidden, this.cfg.motorPool);
        const life = task.a + (at % nA);
        engine.live(job.seeds[life], job.rules, job.worlds[job.which[life]], local.out, at * STRIDE);
        if (++local.at === nG * nA) {
          local.task = null;
          this.finish(task, local.out);
        }
      } while (performance.now() < stop);
      this.dispatch();
    }

    dispose() {
      clearTimeout(this.startup);
      clearTimeout(this.timer);
      for (const w of this.workers) w.thread.terminate();
      this.workers = [];
      this.queue = [];
      this.local = null;
      if (this.url) URL.revokeObjectURL(this.url);
    }
  }

  // sfc32 with its state in the open, so that a saved run continues with the same numbers.
  class Random {
    constructor(state) { this.state = Uint32Array.from(state); }

    static seeded(seed) {
      const rng = new Random([seed, seed ^ 0x9e3779b9, 0x243f6a88, 1]);
      for (let i = 0; i < 20; i++) rng.uniform();
      return rng;
    }

    uniform() {
      const s = this.state, t = (s[0] + s[1] + s[3]) >>> 0;
      s[3]++;
      s[0] = s[1] ^ (s[1] >>> 9);
      s[1] = s[2] + (s[2] << 3);
      s[2] = ((s[2] << 21) | (s[2] >>> 11)) + t;
      return t / 4294967296;
    }

    normal() {
      return Math.sqrt(-2 * Math.log(1 - this.uniform())) * Math.cos(2 * Math.PI * this.uniform());
    }

    below(n) { return Math.floor(this.uniform() * n); }
  }

  function hash(...values) {
    let h = 0x811c9dc5;
    for (const v of values) {
      h = Math.imul(h ^ v, 0xcc9e2d51);
      h = Math.imul(h ^ (h >>> 15), 0x85ebca6b);
      h ^= h >>> 13;
    }
    return h >>> 0;
  }

  // The top bit keeps the lives of training and test apart.
  const trainSeeds = (seed, gen, n) => Array.from({ length: n }, (_, i) => hash(seed, gen, i) >>> 1);
  const testSeeds = Array.from({ length: N_TEST }, (_, i) => (0x80000000 + i) >>> 0);

  // Spread n lives over worlds in proportion to their shares; offset in 0..1 moves the borders.
  function drawWorlds(list, n, offset) {
    return Array.from({ length: n }, (_, i) => {
      let at = (i + offset) / n, w = 0;
      while (w < list.length - 1 && at >= list[w].share) at -= list[w++].share;
      return w;
    });
  }

  function toBase64(array) {
    const bytes = new Uint8Array(array.buffer, array.byteOffset, array.byteLength);
    let text = "";
    for (let i = 0; i < bytes.length; i += 0x8000) {
      text += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    }
    return btoa(text);
  }
  const fromBase64 = text => new Float32Array(Uint8Array.from(atob(text), c => c.charCodeAt(0)).buffer);

  // Same format as the brains in BODY_DATA.
  function toBrain(cfg, genomes, index, more) {
    const { fields, size } = layoutOf(cfg), brain = { body: cfg.key, method: "evolution", mirrored: true,
      nHidden: cfg.nHidden, motorPool: cfg.motorPool, ...cfg.heritage, ...more };
    let at = index * size;
    for (const [key, len] of fields) {
      brain[key] = toBase64(genomes.subarray(at, at + len));
      at += len;
    }
    return brain;
  }

  const numbers = w => (typeof w === "string" ? fromBase64(w) : w);
  function fromBrain(cfg, brain) {
    const { fields, size } = layoutOf(cfg), genome = new Float32Array(size);
    let at = 0;
    for (const [key, len] of fields) {
      const w = key === "freq" && !brain.freq ? [0] : brain[key] && numbers(brain[key]);
      if (!w || w.length !== len) throw new Error(`this brain does not fit the body ${cfg.key}: ${key}`);
      genome.set(w, at);
      at += len;
    }
    return genome;
  }

  // A brain that was made for the usual trunk, in a body whose lists are longer: what it does not know gets weights
  // of 0, so it moves as before and holds the new joints at rest.
  function widen(cfg, brain) {
    const H = brain.nHidden || cfg.nHidden, K = brain.motorPool || 1, half = brain.mirrored ? H / 2 : H;
    if (cfg === bodies[cfg.key] || cfg.nIn === bodies[cfg.key].nIn) return brain;
    const wIn = numbers(brain.w_in), old = [{}, { spine: 2 }, { eyes: true }].map(p => body(cfg.key, null, p)).find(c => wIn.length === c.nIn * half);
    if (!old || cfg.nIn === old.nIn) return brain;
    const wOut = numbers(brain.w_out), ways = c => (brain.mirrored ? c.motorNames.slice(0, c.nMidWays + c.nSideWays) : c.motorNames), M = ways(old).length * K;
    const rows = cfg.inputNames.map(n => old.inputNames.indexOf(n)), columns = ways(cfg).flatMap(n => {
      const way = ways(old).indexOf(n);
      return Array.from({ length: K }, (_, k) => (way < 0 ? -1 : way * K + k));
    });
    const pick = (from, none) => Float32Array.from(columns, c => (c < 0 ? none : numbers(from)[c]));
    return { ...brain, w_in: Float32Array.from({ length: rows.length * half }, (_, n) => (rows[Math.floor(n / half)] < 0 ? 0 : wIn[rows[Math.floor(n / half)] * half + n % half])),
             w_out: Float32Array.from({ length: H * columns.length }, (_, n) => (columns[n % columns.length] < 0 ? 0 : wOut[Math.floor(n / columns.length) * M + columns[n % columns.length]])),
             bias_m: pick(brain.bias_m, 0), th_m: pick(brain.th_m, 1) };
  }

  // Give an engine a brain in the saved format. A mirrored brain stores its left half; any other one
  // stores all weights, row by row: w_in[sense][hidden], w_rec[hidden][hidden], w_out[hidden][motor].
  // Optional: nHidden, motorPool (motor neurons per direction, next to each other), params.
  function loadBrain(engine, cfg, brain) {
    brain = widen(cfg, brain);
    const H = brain.nHidden || cfg.nHidden, K = brain.motorPool || 1;
    engine.tune(brain.params);
    if (brain.mirrored) {
      const keys = ["w_in", "w_rec", "w_out", "bias_h", "th_h", "bias_m", "th_m", "freq"];
      const all = keys.flatMap(k => Array.from(brain[k] ? numbers(brain[k]) : [0]));
      const half = H / 2, nM = (cfg.nMidWays + cfg.nSideWays) * K;
      if (all.length !== (cfg.nIn + H + 2) * half + (H + 2) * nM + 1) throw new Error(`this brain does not fit the body ${cfg.key}`);
      engine.loadHalf(all, 0, H, K);
    } else {
      const whole = Object.fromEntries(["w_in", "w_rec", "w_out", "bias_h", "th_h", "bias_m", "th_m"].map(k => [k, numbers(brain[k])]));
      if (whole.w_in.length !== cfg.nIn * H || whole.w_out.length !== H * cfg.motorNames.length * K) {
        throw new Error(`this brain does not fit the body ${cfg.key}`);
      }
      if (brain.freq) whole.freq = numbers(brain.freq);
      engine.loadWhole(whole, H, K);
    }
    engine.calm();
  }

  // The brain and, if it has them, its brains for getting up, for the flip, for the jump and for the front flip.
  function loadBrains(engine, cfg, brain) {
    engine.forget();
    [brain.getup, brain.flip, brain.jump, brain.frontflip].forEach((other, n) => {
      if (!other) return;
      engine.use(n + 1);
      loadBrain(engine, cfg, other);
    });
    engine.use(0);
    loadBrain(engine, cfg, brain);
    engine.raise(brain.learned);
  }

  // What the hidden spikes of a trained brain say about the angles of its joints on plain ground: linear
  // weights and the usual error, found by a hidden copy of the body that walks for some minutes of its own
  // time at all speeds and turns, a little in every step of the page. Returns a function that does n small
  // pieces of this and gives the result once it is there, or false if the brain cannot walk well enough.
  // One for all bodies with the same born weights and sizes.
  const rehearsals = [];
  function rehearse(cfg, brain, what = rehearsal) {
    const known = rehearsals.find(r => r.what === what && r.cfg === cfg && ["body", "w_in", "w_rec", "w_out"].every(k => r.brain[k] === brain[k]));
    if (known) return known.advance;
    const work = what(cfg, brain);
    let result;
    const advance = pieces => {
      for (; pieces > 0 && result === undefined; pieces--) {
        const { done, value } = work.next();
        if (done) result = value;
      }
      return result;
    };
    rehearsals.push({ what, cfg, brain, advance });
    if (rehearsals.length > 24) rehearsals.shift();
    return advance;
  }
  function* rehearsal(cfg, brain) {
    const { speed: [low, high] = [0, 0] } = brain.commandRange || {}, engine = makeEngine(cfg), rng = Random.seeded(1);
    loadBrains(engine, cfg, { ...brain, getup: null, flip: null, jump: null, frontflip: null, learned: undefined });
    engine.setWorld(fullWorld());
    engine.reset(1);
    const { env, life, sense } = engine, NA = cfg.angles.length, D = engine.net.H + 1, PART = 250, PARTS = 72, CHECKS = 12;
    const square = new Float64Array(D * D), weights = new Float64Array(D * NA), x = new Float64Array(D);
    const between = (from, to) => from + (to - from) * rng.uniform();
    const order = part => { // half of the time an everyday walk, and as if it had learned something
      env.speed = part % 2 ? Math.min(Math.max(between(low - 0.5, high + 1), low), high) : 0.3 * high;
      env.turn = part % 4 === 3 ? between(-1, 1) : 0;
      engine.teach(part % 3 ? between(-0.3, 0.3) : 0, part % 3 ? between(-0.3, 0.3) : 0);
    };
    let count = 0, falls = 0, still = 0;
    const walk = () => { // one tick; false for the first seconds of a life
      engine.tick(false);
      engine.remember(x);
      if (!life.fell) return ++still > 100;
      engine.reset(++falls);
      x.fill(0);
      still = 0;
      return false;
    };
    for (let part = 0; part < PARTS; part++) {
      order(part);
      for (let t = 0; t < PART; t++) {
        if (walk()) {
          count++;
          for (let a = 0; a < D; a++) {
            const v = x[a];
            if (!v) continue;
            for (let b = 0, at = a * D; b <= a; b++) square[at + b] += v * x[b];
            for (let n = 0; n < NA; n++) weights[a * NA + n] += v * sense[cfg.angles[n].plus];
          }
        }
        yield;
      }
    }
    if (falls > PARTS / 8) return false;
    // least squares: Cholesky, then forwards and backwards
    for (let a = 0; a < D; a++) {
      square[a * D + a] += 0.0005 * count;
      for (let b = 0; b <= a; b++) {
        let s = square[a * D + b];
        for (let k = 0; k < b; k++) s -= square[a * D + k] * square[b * D + k];
        square[a * D + b] = a === b ? Math.sqrt(s) : s / square[b * D + b];
      }
      if (a % 4 === 3) yield;
    }
    for (let step = 0; step < 2 * D; step++) {
      const a = step < D ? step : 2 * D - 1 - step, [k0, k1] = step < D ? [0, a] : [a + 1, D];
      for (let k = k0; k < k1; k++) {
        const v = step < D ? square[a * D + k] : square[k * D + a];
        for (let n = 0; n < NA; n++) weights[a * NA + n] -= v * weights[k * NA + n];
      }
      for (let n = 0; n < NA; n++) weights[a * NA + n] /= square[a * D + a];
      if (step % 16 === 15) yield;
    }
    // the usual error, averaged over 2.5 s
    const error = new Float64Array(NA), noise = new Float64Array(NA);
    for (let part = 0; part < CHECKS; part++) {
      order(part);
      for (let t = 0; t < PART; t++) {
        const steady = walk() && t >= PART / 2;
        for (let n = 0; steady && n < NA; n++) {
          let s = -sense[cfg.angles[n].plus];
          for (let a = 0; a < D; a++) s += x[a] * weights[a * NA + n];
          error[n] += s / (PART / 2);
        }
        yield;
      }
      for (let n = 0; n < NA; n++) noise[n] += error[n] ** 2 / CHECKS;
      error.fill(0);
    }
    return { weights, noise: noise.map(v => Math.max(Math.sqrt(v), 0.005)) };
  }

  // What a body feels next, from what it feels now and from its own commands: linear weights and the usual error of each
  // sense, found in the same way, but with small kicks and twitches, so that it learns what its muscles do.
  function* foresight(cfg, brain) {
    const { speed: [low, high] = [0, 0] } = brain.commandRange || {}, engine = makeEngine(cfg), rng = Random.seeded(77);
    loadBrains(engine, cfg, { ...brain, getup: null, flip: null, jump: null, frontflip: null, learned: undefined });
    engine.setWorld(fullWorld());
    engine.reset(1);
    const { env, life, noise, fore } = engine, { size: S, width: D } = fore, M = cfg.muscles.length, TICKS = 24000, CHECK = 3000;
    const square = new Float64Array(D * D), weights = new Float64Array(D * S), x = new Float64Array(D), was = new Float64Array(S), usual = new Float64Array(S);
    const top = Math.min(high, 3.3), between = (from, to) => from + (to - from) * rng.uniform();
    let count = 0, falls = 0, still = 0;
    fore.watch = true;
    const keep = fore.felt.length / S, last = n => ((fore.count - 1 - n) % keep + keep) % keep;
    const walk = () => { // one tick; then x holds the features and was the senses before it
      engine.tick(false);
      if (life.fell) { engine.reset(++falls + 1); still = 0; return false; }
      if (++still < 40) return false;
      const a = last(1) * S, g = last(0) * M, c = last(0) * 2;
      for (let i = 0; i < S; i++) x[i] = was[i] = fore.felt[a + i];
      for (let m = 0; m < M; m++) x[S + m] = fore.given[g + m];
      x[S + M] = fore.clock[c]; x[S + M + 1] = fore.clock[c + 1]; x[S + M + 2] = env.speed / 2; x[S + M + 3] = 1;
      return true;
    };
    for (let t = 0; t < TICKS; t++) {
      if (t % 250 === 0) {
        env.speed = between(0.3, top);
        env.turn = t % 1000 === 750 ? between(-1, 1) : 0;
      }
      if (t % 200 === 100 && !life.fell) {
        const a = 2 * Math.PI * rng.uniform(), push = 0.6 * rng.uniform() * cfg.kickSize;
        engine.shove(push * Math.cos(a), 0, push * Math.sin(a));
      }
      for (let m = 0; m < M; m++) noise[m] = 0.85 * noise[m] + 0.08 * between(-1, 1);
      if (walk()) {
        count++;
        const now = last(0) * S;
        for (let a = 0; a < D; a++) {
          const v = x[a];
          if (!v) continue;
          for (let b = 0, at = a * D; b <= a; b++) square[at + b] += v * x[b];
          for (let n = 0; n < S; n++) weights[a * S + n] += v * (fore.felt[now + n] - was[n]);
        }
      }
      yield;
    }
    if (falls > TICKS / 400 || count < TICKS / 2) return false;
    for (let a = 0; a < D; a++) square[a * D + a] += 2e-4 * TICKS;
    yield* solve(square, weights, D, S);
    noise.fill(0);
    env.speed = Math.min(COMMON.lessonSpeed, top);
    env.turn = 0;
    engine.reset(78);
    let seen = still = 0;
    for (let t = 0; t < CHECK; t++) {
      if (walk() && still > 100) {
        seen++;
        const now = last(0) * S;
        for (let n = 0; n < S; n++) {
          let e = fore.felt[now + n] - was[n];
          for (let a = 0; a < D; a++) e -= x[a] * weights[a * S + n];
          usual[n] += e * e;
        }
      }
      yield;
    }
    if (seen < CHECK / 2) return false;
    return { weights, noise: usual.map(v => Math.max(v / seen, 1e-5)) };
  }
  // Least squares: square * result = weights, by Cholesky, then forwards and backwards; square is its lower half.
  function* solve(square, weights, D, S) {
    for (let a = 0; a < D; a++) {
      for (let b = 0; b <= a; b++) {
        let s = square[a * D + b];
        for (let k = 0; k < b; k++) s -= square[a * D + k] * square[b * D + k];
        square[a * D + b] = a === b ? Math.sqrt(s) : s / square[b * D + b];
      }
      if (a % 4 === 3) yield;
    }
    for (let step = 0; step < 2 * D; step++) {
      const a = step < D ? step : 2 * D - 1 - step, [k0, k1] = step < D ? [0, a] : [a + 1, D];
      for (let k = k0; k < k1; k++) {
        const v = step < D ? square[a * D + k] : square[k * D + a];
        for (let n = 0; n < S; n++) weights[a * S + n] -= v * weights[k * S + n];
      }
      for (let n = 0; n < S; n++) weights[a * S + n] /= square[a * D + a];
      if (step % 16 === 15) yield;
    }
  }

  // Random, unstructured brains; a per-genome threshold gain spreads them from calm to manic.
  function randomGenomes(cfg, rng, pop) {
    const { fields, size } = layoutOf(cfg), genomes = new Float32Array(pop * size);
    let at = 0;
    for (let g = 0; g < pop; g++) {
      const gain = Math.exp(0.4 * rng.normal());
      for (const [key, len, mean, spread] of fields) {
        for (let i = 0; i < len; i++) {
          const v = mean + spread * rng.normal();
          genomes[at++] = key === "th_h" ? Math.max(gain * v, TH_MIN)
            : key === "th_m" ? Math.max(v, TH_MIN) : v;
        }
      }
    }
    return genomes;
  }

  // factor scales how many genes change
  function mutate(cfg, rng, genomes, index, sigma, factor = 1) {
    const { fields, size } = layoutOf(cfg);
    let at = index * size;
    for (const [key, len, , spread] of fields) {
      for (const end = at + len; at < end; at++) {
        const dice = rng.uniform();
        if (dice > (MUTATED + JUMPED) * factor) continue;
        genomes[at] += (dice < JUMPED * factor ? JUMP * Math.min(sigma, 1) : sigma) * spread * rng.normal();
        if (key.startsWith("th")) genomes[at] = Math.max(genomes[at], TH_MIN);
      }
    }
  }

  // The first generation: random brains, or one brain and its mutated copies. Each founds a family.
  function firstPopulation(cfg, rng, origin, pop) {
    const { size } = layoutOf(cfg), [first] = cfg.sigmas, sigma = new Float32Array(pop).fill(first);
    const family = Array.from({ length: pop }, (_, g) => g);
    if (origin === "random") return { genomes: randomGenomes(cfg, rng, pop), sigma, family };
    const parent = fromBrain(cfg, origin), genomes = new Float32Array(pop * size);
    for (let g = 0; g < pop; g++) {
      genomes.set(parent, g * size);
      if (g > 0) mutate(cfg, rng, genomes, g, first);
    }
    return { genomes, sigma, family };
  }

  // Next generation: elites unchanged; the rest are children of tournament winners, who take about
  // half of their neurons from a second parent and then mutate. The better parent gives the family.
  function breed(cfg, rng, parents, pop, factor) {
    const { fitness } = parents, n = fitness.length, { size, blocks } = layoutOf(cfg), [, smallest, largest] = cfg.sigmas;
    const genomes = new Float32Array(pop * size), sigma = new Float32Array(pop), family = [];
    const ranked = Array.from(fitness.keys()).sort((a, b) => fitness[b] - fitness[a]);
    const winner = () => {
      let best = rng.below(n);
      for (let k = 1; k < K_TOUR; k++) {
        const rival = rng.below(n);
        if (fitness[rival] > fitness[best]) best = rival;
      }
      return best;
    };
    for (let g = 0; g < pop; g++) {
      let from = ranked[g], other = from;
      if (g >= N_ELITE) {
        from = winner();
        other = winner();
        if (fitness[other] > fitness[from]) [from, other] = [other, from];
      }
      genomes.set(parents.genomes.subarray(from * size, (from + 1) * size), g * size);
      sigma[g] = parents.sigma[from];
      family[g] = parents.family[from];
      if (g < N_ELITE) continue;
      if (other !== from && rng.uniform() < CROSSED) {
        for (const block of blocks) {
          if (rng.uniform() < 0.5) for (const i of block) genomes[g * size + i] = parents.genomes[other * size + i];
        }
      }
      // each lineage carries its own step size, which mutates first and is selected with the brain
      sigma[g] = Math.min(Math.max(sigma[g] * Math.exp(0.25 * rng.normal()), smallest), largest);
      mutate(cfg, rng, genomes, g, sigma[g], factor);
    }
    return { genomes, sigma, family };
  }

  // A family's name: three short syllables.
  function familyName(id) {
    const starts = "b d f g k l m n p r s t v z".split(" "), vowels = "a e i o u".split(" ");
    let h = (id + 1) * 2654435761 >>> 0, name = "";
    for (let n = 0; n < 3; n++) {
      name += starts[h % starts.length] + vowels[(h >>> 8) % vowels.length];
      h = Math.imul(h ^ (h >>> 13), 0x5bd1e995) >>> 0;
    }
    return name[0].toUpperCase() + name.slice(1);
  }

  // Golden-ratio steps keep the hues of neighbouring founders far apart.
  const familyTag = id => ({ id, name: familyName(id), hue: (id * 0.6180339887498949) % 1 });

  function largestFamilies(family) {
    const size = new Map();
    for (const id of family) size.set(id, (size.get(id) || 0) + 1);
    const families = [...size].sort((a, b) => b[1] - a[1] || a[0] - b[0]).slice(0, MAX_FAMILIES)
      .map(([id, n]) => ({ ...familyTag(id), share: n / family.length }));
    return { families, familyCount: size.size };
  }

  // Per-genome means over the lives. A creature that falls keeps the metres it has made.
  function score(cfg, out, nGenomes, nLives, rules) {
    const s = { fitness: [], upright: [], dist: [], rate: [], falls: [], slip: [], capped: [], walked: [] }, neurons = cfg.nHidden + cfg.nMotor * cfg.motorPool;
    for (let g = 0; g < nGenomes; g++) {
      let seconds = 0, metres = 0, spikes = 0, falls = 0, slip = 0, costs = 0, price = 0, capped = 0, walked = 0;
      for (let i = g * nLives * STRIDE; i < (g + 1) * nLives * STRIDE; i += STRIDE) {
        seconds += out[i];
        metres += out[i + 1];
        spikes += out[i + 2];
        falls += out[i + 4];
        slip += out[i + 5];
        const paid = rules.spikeCost * out[i + 2], muscles = out[i + 3] - paid, most = Math.max(out[i + 1], 0) / 2;
        price += cfg.thrift * paid * cfg.priceNeurons / neurons * rules.lifeTime / out[i];
        const cost = cfg.thrift * muscles + cfg.slipCost * out[i + 5] + cfg.jerkCost * out[i + 6] + cfg.shakeCost * out[i + 7];
        costs += Math.min(cost, most);
        if (out[i + 1] >= 3) {
          walked++;
          if (cost > most) capped++;
        }
      }
      s.fitness.push((metres - price - costs - cfg.fallCost[rules.pushes > 0 ? 1 : 0] * falls) / nLives);
      s.capped.push(capped);
      s.walked.push(walked);
      s.falls.push(falls / nLives);
      s.slip.push(slip / nLives);
      s.upright.push(seconds / nLives);
      s.dist.push(metres / nLives);
      s.rate.push(spikes / (seconds * neurons));
    }
    return s;
  }

  const mean = a => a.reduce((sum, v) => sum + v, 0) / a.length;

  class BodyTrainer {
    constructor({ body: key, from = "random", seed = Math.random() * 2 ** 32, spikeCost, pop, mutation, workers, assist, pushes,
                  terrain, lifeTime, world, worlds } = {}) {
      this.body = key || from?.body || "dog";
      this.cfg = body(this.body);
      this.running = false;
      this.disposed = false;
      this.onGeneration = this.onTest = this.onError = null;
      this.workers = workers;
      this.pool = null;
      this.job = null;      // lives of the generation in flight
      this.testing = false;
      this.run = 0;         // changes on every start and pause
      if (from && typeof from === "object" && from.genomes !== undefined) this.restore(from);
      else {
        const origin = typeof from === "string" && from !== "random" ? startsOf(this.body)[from] : from;
        if (!origin) throw new Error(`unknown brain: ${from}`);
        this.cfg = shaped(this.cfg, origin);
        if (origin !== "random") fromBrain(this.cfg, origin); // fail now, not in the first generation
        this.origin = origin;
        this.seed = seed >>> 0;
        this.rng = Random.seeded(this.seed);
        this.generation = 0;
        this.parents = null; // the last evaluated population: { genomes, sigma, family, fitness }
        this.history = [];
        this.milestones = [];
        this.milestoneStep = 50;
        this.best = null;    // the champion with the best test: { generation, brain, dist, upright, value }
        this.pending = [];   // champions waiting for their test: { generation, brain, rules }
        this.spikeCost = this.cfg.spikeCost;
        this.assist = origin === "random" ? this.cfg.startAssist : origin.assist || 0; // sideways support, 0..1
        this.kicks = this.cfg.heritage.trained ? KICKS_TRAINED : 0; // strength of the kicks in training, as in BodySim.kick
        this.ownKicks = true;   // whether they grow by themselves; setting pushes ends that
        this.mutation = 1;      // factor on the number of genes that change
        this.world = {};        // where it trains: any of the fields of WORLD, and a name; the rest is neutral
        this.worlds = null;     // or several worlds, one drawn for each life: [{ name, share, world }]
        this.stages = [];       // where it has trained: { name, worlds, from, to }
        this.lifeTime = this.cfg.maxTime;
        this.events = [];       // the chronicle: { generation, text }
        this.pop = this.cfg.nHidden > 100 ? 40 : 120; // large brains take longer
      }
      if (spikeCost !== undefined) this.spikeCost = spikeCost;
      if (pop !== undefined) this.pop = pop;
      if (assist !== undefined) this.assist = assist;
      if (pushes !== undefined) this.pushes = pushes;
      if (mutation !== undefined) this.mutation = mutation;
      if (world !== undefined) this.world = world;
      if (worlds !== undefined) this.worlds = worlds;
      if (terrain !== undefined) this.terrain = terrain;
      if (lifeTime !== undefined) this.lifeTime = lifeTime;
    }

    // The bumps of the training world, for pages that know only this setting.
    get terrain() { return fullWorld(this.world).terrain; }
    set terrain(terrain) { this.world = { ...this.world, terrain }; }

    // The worlds of the next generation: { name, list: [{ name, share, world }] }.
    setting() {
      const several = Array.isArray(this.worlds) ? this.worlds.filter(w => w && !(w.share <= 0)) : [];
      if (!several.length) return { name: nameWorld(this.world), list: [{ name: nameWorld(this.world), share: 1, world: fullWorld(this.world) }] };
      const sum = several.reduce((a, w) => a + (Number(w.share) || 1), 0);
      const list = several.map(w => ({ name: nameWorld({ name: w.name, ...w.world }), share: (Number(w.share) || 1) / sum, world: fullWorld(w.world) }));
      return { name: list.length > 1 ? "Mix" : list[0].name, list };
    }

    // Every single world used so far, the latest ones if there were many.
    triedWorlds() {
      const seen = new Map();
      for (const { name, world } of this.stages.flatMap(s => s.worlds)) {
        const key = JSON.stringify(world);
        seen.delete(key);
        seen.set(key, { name, world });
      }
      return [...seen.values()].slice(-MAX_WORLD_TESTS);
    }

    get pushes() { return this.kicks; }
    set pushes(strength) { // null: let the lessons decide
      this.ownKicks = strength === null || strength === undefined;
      if (!this.ownKicks) this.kicks = Math.min(Math.max(Number(strength) || 0, 0), 1);
    }

    start() {
      if (this.running || this.disposed) return;
      this.running = true;
      this.run++;
      if (!this.pool) this.pool = new Pool(this.cfg, msg => this.emit("onError", msg), this.workers);
      this.testNext();
      this.evolve();
    }

    // Drops the generation in flight; start() repeats it with the same random numbers.
    pause() {
      if (!this.running) return;
      this.running = false;
      this.run++;
      if (this.job) this.pool.cancel(this.job);
      this.job = null;
    }

    dispose() {
      this.pause();
      this.disposed = true;
      if (this.pool) this.pool.dispose();
      this.pool = null;
    }

    // A listener that throws must not stop the training.
    emit(name, info) {
      if (this.disposed || !this[name]) return;
      try {
        this[name](info);
      } catch (err) {
        setTimeout(() => { throw err; });
      }
    }

    // Nothing in the saved state changes before the whole generation has been evaluated.
    evolve() {
      const { cfg } = this, t0 = performance.now(), generation = this.generation + 1;
      const spikeCost = Math.max(Number(this.spikeCost) || 0, 0);
      const pop = Math.min(Math.max(Math.round(Number(this.pop)) || 40, POP_MIN), POP_MAX);
      const within = (x, low, high, usual) => (Number.isFinite(Number(x)) ? Math.min(Math.max(Number(x), low), high) : usual);
      const place = this.setting(), last = this.stages.at(-1), moved = !last || last.name !== place.name
        || JSON.stringify(last.worlds) !== JSON.stringify(place.list);
      // in a new world the kicks start gently again
      const kicks = moved && last && this.ownKicks && this.kicks > 0 ? KICK_FIRST : this.kicks;
      const rules = this.rules(spikeCost, kicks, within(this.lifeTime, 4, 60, cfg.maxTime));
      const nLives = Math.max(rules.pushes > 0 ? LIVES_KICKED : LIVES, place.list.length);
      const rng = new Random(this.rng.state);
      const next = this.parents ? breed(cfg, rng, this.parents, pop, within(this.mutation, 0.1, 8, 1))
        : firstPopulation(cfg, rng, this.origin, pop);
      this.job = this.pool.submit({
        genomes: next.genomes, nGenomes: pop, rules, seeds: trainSeeds(this.seed, generation, nLives),
        worlds: place.list.map(w => w.world), which: drawWorlds(place.list, nLives, hash(this.seed, generation, 0x776f) / 2 ** 32),
        done: out => {
          this.job = null;
          const s = score(cfg, out, pop, nLives, rules);
          const best = s.fitness.indexOf(Math.max(...s.fitness));
          if (moved) {
            this.stages.push({ name: place.name, worlds: place.list, from: generation, to: generation });
            this.kicks = kicks;
            this.best = null; // tests in different worlds do not compare
          }
          this.stages.at(-1).to = generation;
          this.generation = generation;
          this.rng = rng;
          this.parents = { ...next, fitness: s.fitness, dist: s.dist, upright: s.upright };
          const champion = toBrain(cfg, next.genomes, best,
                                   { label: `Generation ${generation}`, generation, assist: rules.assist, trainedIn: this.trainedIn() });
          champion.family = familyTag(next.family[best]);
          const { families, familyCount } = largestFamilies(next.family);
          const info = {
            generation, world: place.name, fitMax: s.fitness[best], fitMean: mean(s.fitness), rateMean: mean(s.rate),
            uprightMean: mean(s.upright), uprightBest: s.upright[best],
            distMean: mean(s.dist), distBest: s.dist[best], capped: mean(s.capped) / (mean(s.walked) || 1), assist: rules.assist, pushes: rules.kicks, familyCount, ms: performance.now() - t0,
          };
          this.record(info);
          this.chronicle(info, families, s.falls[best]);
          const tenth = Array.from(s.fitness.keys()).sort((a, b) => s.fitness[b] - s.fitness[a]).slice(0, Math.ceil(pop / 10));
          this.advance(mean(tenth.map(g => s.dist[g])), mean(tenth.map(g => s.falls[g])));
          if (this.isTested(generation) || this.isMilestone(generation)) {
            this.pending.push({ generation, brain: champion, rules, worlds: place.list, tried: this.triedWorlds(), stage: this.stages.length });
            this.testNext();
          }
          const { run } = this;
          this.emit("onGeneration", { ...info, families, champion, top: this.crowd(5, false), events: [...this.events] });
          if (this.run === run) this.evolve();
        },
      });
    }

    // The conditions of a life in training. env.pushes 3 makes kicks of up to BodySim.kick strength 1.
    rules(spikeCost, kicks, lifeTime) {
      return { spikeCost, assist: this.assist, kicks, pushes: 3 * kicks, pushGap: KICK_GAP, lifeTime,
               tumble: Math.min(kicks / KICK_TOP, 1) };
    }

    // The worlds that shaped the brains of this run, and before it those of the brain it started from.
    trainedIn() {
      const list = [...(this.origin.trainedIn || [])];
      for (const { name, from, to } of this.stages) list.push({ name, generations: to - from + 1 });
      return list;
    }

    // The lessons follow how far the best tenth of the generation walked and how often it fell.
    advance(dist, falls) {
      const round = x => Math.round(x * 100) / 100;
      if (this.kicks === 0 && this.assist > 0) {
        const step = dist > SUPPORT_LESSON && falls < KICK_LESSON[0] ? -SUPPORT_STEP : falls > KICK_LESSON[1] ? SUPPORT_STEP : 0;
        this.assist = round(Math.min(Math.max(this.assist + step, 0), this.cfg.startAssist || 1));
      } else if (this.ownKicks && this.kicks === 0) {
        if (dist > KICKS_FROM) this.kicks = KICK_FIRST;
      } else if (this.ownKicks) {
        const step = falls < KICK_LESSON[0] ? KICK_STEP : falls > KICK_LESSON[1] ? -KICK_STEP : 0;
        this.kicks = round(Math.min(Math.max(this.kicks + step, KICK_FIRST), KICK_TOP));
      }
    }

    // What happened for the first time.
    chronicle({ generation, distBest, pushes }, families, falls) {
      const once = (key, text) => {
        if (this.events.some(e => e.key === key)) return;
        this.events.push({ generation, key, text });
      };
      if (distBest >= 1) once("1 m", "The first metre");
      if (distBest >= 10) once("10 m", "The first 10 metres");
      if (pushes >= 0.5 && falls === 0) once("kick", "The best brain stays up under hard kicks");
      const lead = families[0], record = Math.max(0, ...this.events.map(e => e.metres || 0));
      if (lead.share > 0.5) once(`family ${lead.id}`, `The family ${lead.name} takes over`);
      if (distBest > Math.max(record * 1.25, 2)) {
        this.events.push({ generation, key: `record ${generation}`, metres: distBest, text: `A new record: ${distBest.toFixed(1)} m` });
      }
    }

    // The best n of the last generation: { name, family, dist, upright, brain }.
    crowd(n = 5, brains = true) {
      if (!this.parents) return [];
      const { fitness, genomes, family, dist, upright } = this.parents;
      return Array.from(fitness.keys()).sort((a, b) => fitness[b] - fitness[a]).slice(0, n).map((g, rank) => {
        const tag = familyTag(family[g]);
        const one = { name: `${tag.name} ${rank + 1}`, family: tag, dist: dist[g], upright: upright[g] };
        if (brains) {
          one.brain = toBrain(this.cfg, genomes, g, { label: one.name, generation: this.generation, assist: this.assist,
                                                         trainedIn: this.trainedIn() });
          one.brain.family = tag;
        }
        return one;
      });
    }

    // Long runs keep the recent past in full and every other entry of the older half.
    record(info) {
      this.history.push(info);
      if (this.history.length <= MAX_HISTORY) return;
      const half = MAX_HISTORY / 2;
      this.history.splice(0, half, ...this.history.slice(0, half).filter((_, i) => i % 2 === 0));
    }

    isTested(gen) { return gen === 1 || gen % TEST_EVERY === 0; }

    isMilestone(gen) { return EARLY_MILESTONES.includes(gen) || gen % this.milestoneStep === 0; }

    // Tests run one at a time beside the training. A champion leaves the list once its result is in.
    testNext() {
      if (this.testing || !this.pool || !this.pending.length) return;
      this.testing = true;
      const { cfg } = this, { generation, brain, rules, worlds, tried } = this.pending[0], genomes = fromBrain(cfg, brain);
      const tested = this.isTested(generation);
      // first as in training; then, for the record, in every world used so far, without kicks
      this.pool.submit({
        genomes, nGenomes: 1, rules, seeds: testSeeds, worlds: worlds.map(w => w.world), which: drawWorlds(worlds, N_TEST, 0.5),
        done: out => {
          if (!tested) return this.finishTest(out, []);
          this.pool.submit({
            genomes, nGenomes: 1, rules: { ...rules, kicks: 0, pushes: 0, tumble: 0 }, worlds: tried.map(w => w.world),
            seeds: tried.flatMap(() => testSeeds.slice(0, N_WORLD_TEST)),
            which: tried.flatMap((_, w) => Array(N_WORLD_TEST).fill(w)),
            done: more => {
              const each = N_WORLD_TEST * STRIDE;
              this.finishTest(out, tried.map(({ name }, w) => {
                const s = score(cfg, more.subarray(w * each, (w + 1) * each), 1, N_WORLD_TEST, rules);
                return { name, dist: s.dist[0], falls: s.falls[0] };
              }));
            },
          });
        },
      });
    }

    finishTest(out, byWorld) {
      this.testing = false;
      const { cfg } = this, { generation, brain, rules, stage } = this.pending.shift(), tested = this.isTested(generation);
      const s = score(cfg, out, 1, N_TEST, rules), upright = s.upright[0], dist = s.dist[0];
      const error = (at, m) => {
        let sum = 0;
        for (let i = at; i < out.length; i += STRIDE) sum += (out[i] - m) ** 2;
        return Math.sqrt(sum / (N_TEST - 1) / N_TEST);
      };
      // metres without support, and under pushes, count for more
      const early = rules.pushes > 0 ? 0 : cfg.fallCost[1] - cfg.fallCost[0]; // here a fall always costs the same
      const value = (s.fitness[0] - early * s.falls[0]) * (rules.assist > 0 ? (1 - rules.assist) / 2 : 1) * (1 + rules.pushes / 2);
      const result = { generation, brain, dist, upright, value, byWorld };
      if (this.isMilestone(generation)) this.addMilestone(result);
      if (tested && stage === this.stages.length && !(value <= this.best?.value)) this.best = result;
      this.testNext();
      if (tested) {
        this.emit("onTest", { generation, dist, distSe: error(1, dist), upright, uprightSe: error(0, upright), rate: s.rate[0],
                              falls: s.falls[0], slip: s.slip[0], assist: rules.assist, pushes: rules.kicks, brain, byWorld });
      }
    }

    addMilestone(milestone) {
      this.milestones.push(milestone);
      while (this.milestones.length > MAX_MILESTONES) {
        this.milestoneStep *= 2;
        const kept = this.milestones.filter(m => this.isMilestone(m.generation));
        this.milestones.splice(0, Infinity, ...kept);
      }
    }

    save() {
      const { parents } = this;
      return {
        version: 2, body: this.body, assist: this.assist, kicks: this.kicks, ownKicks: this.ownKicks,
        mutation: this.mutation, world: { ...this.world }, worlds: this.worlds && [...this.worlds],
        stages: this.stages.map(s => ({ ...s })), lifeTime: this.lifeTime, events: this.events.map(e => ({ ...e })), origin: this.origin, seed: this.seed, spikeCost: this.spikeCost,
        pop: this.pop, generation: this.generation, rng: Array.from(this.rng.state),
        genomes: parents && toBase64(parents.genomes), sigma: parents && Array.from(parents.sigma),
        fitness: parents && [...parents.fitness], dist: parents && [...parents.dist],
        upright: parents && [...parents.upright], families: parents && [...parents.family],
        best: this.best && { ...this.best },
        history: this.history.map(h => ({ ...h })), milestones: this.milestones.map(m => ({ ...m })),
        milestoneStep: this.milestoneStep, pending: this.pending.map(p => ({ ...p })),
      };
    }

    restore(saved) {
      this.cfg = shaped(this.cfg, saved.origin);
      const { origin, seed, spikeCost, pop, generation, milestoneStep, assist } = saved, { size } = layoutOf(this.cfg);
      if (saved.body !== this.body) {
        throw new Error(`this saved training run is for the body ${saved.body || "of an older version"}, not ${this.body}`);
      }
      const genomes = saved.genomes && fromBase64(saved.genomes);
      const n = genomes ? genomes.length / size : 0;
      if (saved.version !== 2 || !Number.isInteger(n) || (generation > 0 && !n)
          || (n && (saved.sigma.length !== n || saved.fitness.length !== n
            || saved.families.length !== n))) {
        throw new Error("this saved training run cannot be read");
      }
      Object.assign(this, { origin, seed, spikeCost, pop, generation, milestoneStep, assist });
      const { kicks = saved.pushes || 0, ownKicks = true, mutation = 1, terrain = 0, lifeTime = this.cfg.maxTime } = saved;
      const { world = { terrain }, worlds = null } = saved; // older runs know only the bumps
      const stages = saved.stages?.map(s => ({ ...s })) || (generation > 0
        ? [{ name: nameWorld(world), worlds: [{ name: nameWorld(world), share: 1, world: fullWorld(world) }], from: 1, to: generation }] : []);
      Object.assign(this, { kicks, ownKicks, mutation, world, worlds, stages, lifeTime, events: (saved.events || []).map(e => ({ ...e })) });
      this.rng = new Random(saved.rng);
      this.parents = n ? { genomes, sigma: Float32Array.from(saved.sigma), family: [...saved.families],
                           fitness: [...saved.fitness], dist: [...(saved.dist || saved.fitness)],
                           upright: [...(saved.upright || saved.fitness)] } : null;
      this.best = saved.best && { ...saved.best };
      this.history = saved.history.map(h => ({ ...h }));
      this.milestones = saved.milestones.map(m => ({ ...m }));
      const current = this.stages.at(-1)?.worlds; // for tests waiting in older saves
      this.pending = saved.pending.map(p => ({ worlds: current, tried: current, stage: this.stages.length, ...p }));
    }
  }



  /* ---------------------------------------------------------------- the body as the page sees it */

  // Rotation matrix (row-major) to a quaternion.
  function toQuat(m, out) {
    const [a, , , , b, , , , c] = m, t = a + b + c;
    let x, y, z, s;
    if (t > 0) { x = m[7] - m[5]; y = m[2] - m[6]; z = m[3] - m[1]; s = 1 + t; }
    else if (a > b && a > c) { x = 1 + a - b - c; y = m[1] + m[3]; z = m[2] + m[6]; s = m[7] - m[5]; }
    else if (b > c) { x = m[1] + m[3]; y = 1 + b - a - c; z = m[5] + m[7]; s = m[2] - m[6]; }
    else { x = m[2] + m[6]; y = m[5] + m[7]; z = 1 + c - a - b; s = m[3] - m[1]; }
    const n = 1 / Math.hypot(x, y, z, s);
    out[0] = x * n; out[1] = y * n; out[2] = z * n; out[3] = s * n;
  }

  const DEFAULT_BODY = "dog";

  // Settings of the world that the page can offer as sliders; value is the neutral one.
  const SETTINGS = [
    { key: "terrain", label: "Bumps", min: 0, max: 1, step: 0.05, value: 0, unit: "" },
    { key: "friction", label: "Grip", min: 0.1, max: 1.5, step: 0.05, value: 1, unit: "x" },
    { key: "load", label: "Load on the back", min: 0, max: 20, step: 1, value: 0, unit: "kg" },
    { key: "wind", label: "Side wind", min: -80, max: 80, step: 5, value: 0, unit: "N" },
    { key: "strength", label: "Muscle strength", min: 0.5, max: 1.5, step: 0.05, value: 1, unit: "x" },
    { key: "clutter", label: "Obstacles", min: 0, max: 4, step: 0.05, value: 0, unit: "" },
    { key: "tall", label: "Obstacle height", min: 0.5, max: 1.7, step: 0.05, value: 1, unit: "x" },
    { key: "stairs", label: "Stairs", min: 0, max: 0.25, step: 0.01, value: 0, unit: "m" },
    { key: "sag", label: "Slow nerves", min: 0, max: 0.2, step: 0.01, value: 0, unit: "s" },
  ];

  class BodySim {
    static cfg = bodies[DEFAULT_BODY];
    static world = world;
    static settings = SETTINGS;
    static shapes = SHAPES; // the limb sizes that s.shape takes
    static bodyOf = body; // (key, shape, params of its brain): all lengths, masses and strengths of a body as tables
    // The generated maps: the settings of each as [least, usual, most]; a map as an object and as a short text to share.
    static maps = MAPS;
    static mapOf = mapOf;
    static groundOf = groundOf; // the numbers of the height formula
    static mapText = mapText;
    static newSeed = newSeed;

    // The bodies in display order.
    static get bodies() {
      return Object.values(bodies).map(b => ({ key: b.key, label: b.label, blurb: b.blurb, nParts: b.parts.length,
                                               nJoints: b.links.length - 1, brainKeys: Object.keys(brainsOf(b.key)) }));
    }

    // brain: a key of the body's brains, a brain object, or null for a silent brain.
    constructor(brain, { body: key, seed = 1, spikeCost = COMMON.spikeCost, pushes = true, shape } = {}) {
      this.seed = seed;
      this.sizes = shapeOf(shape);
      this.spikeCost = spikeCost;
      this.gravity = COMMON.gravity;
      this.floorTilt = 0;
      this.land = this.ground = null;
      this.pushes = pushes;
      this.throttle = "normal";
      this.assist = 0;
      this.autoGetUp = true; // for brains that can get up by themselves
      this.eyes = true; // for brains that see: false closes them
      this.learning = false; // let the brain adapt to its world while it lives, if it takes orders
      for (const { key: name, value } of SETTINGS) this[name] = value;
      this.command = { speed: COMMON.lessonSpeed, turn: 0, skill: "move" }; // for bodies that take orders
      this.setBody(key || brain?.body || DEFAULT_BODY, brain);
    }

    // Swap the creature; without a brain it gets its evolved one, or else its trained one, or a silent one.
    setBody(key, brain = startsOf(key).final || startsOf(key).athlete || null) {
      this.body = null;
      this.bodyKey = key;
      this.setBrain(brain);
      this.reset();
    }

    // A new engine, and new lists for the page to read.
    build(cfg) {
      this.body = cfg;
      this.engine = makeEngine(this.body);
      this.parts = this.body.parts.map(({ role, side, shape, size }) =>
        ({ shape, size, role, side, pos: [0, 0, 0], quat: [0, 0, 0, 1] }));
      this.joints = this.body.links.slice(1).map(({ name, side }) =>
        ({ name, side, pos: [0, 0, 0], angle: 0, target: 0, load: 0 }));
      this.spots = Array.from({ length: this.body.touch.length + 8 }, () => ({ pos: [0, 0, 0], force: 0 }));
      this.kickPart = this.body.parts.findIndex(p => p.link === this.body.kickLink);
      this.contacts = [];
      this.obstacles = [];
      this.shownObstacles = -1;
      this.com = [0, 0, 0];
      this.floor = { tilt: 0, point: [0, 0, 0] }; // the plane through point; uphill towards +x
      this.state = {};
      // what a body with eyes sees: of every ray where it starts, what it meets and how many metres that is higher than
      // expected; empty without eyes or while they are closed
      this.sight = [];
      this.learned = { changed: 0, gain: [1, 1], error: 0, delay: 0, canLead: false, seconds: 0, active: false, memories: [], current: 0, checking: false, event: null, canRemember: false };
    }

    setBrain(brain) {
      const key = this.bodyKey, named = typeof brain === "string", found = named ? brainsOf(key)[brain] : brain, fresh = !this.body;
      const cfg = body(key, this.sizes, found?.params), other = cfg !== this.body;
      if (other) this.build(cfg); // for the other kind of trunk the body starts again
      if (named && !found) throw new Error(`unknown brain for ${cfg.key}: ${brain}`);
      if (found?.body && found.body !== cfg.key) throw new Error(`this brain belongs to the body ${found.body}`);
      if (found) loadBrains(this.engine, cfg, found);
      else this.engine.forget();
      this.brain = found || null;
      this.canLearn = !!this.engine.habit.born;
      this.engine.habit.normal = this.rehearse = null;
      this.engine.fore.model = this.foresee = null;
      this.brainKey = named ? brain : null;
      this.silent = !found;
      this.assist = found?.assist || 0;
      this.canGetUp = !!found?.getup;
      this.canFlip = !!(found?.flip || found?.frontflip);
      this.canFrontFlip = !!found?.frontflip;
      this.canJump = !!found?.jump;
      this.jumpTicks = 0;
      this.skills = [...(found?.skills || [])].filter(s => !["getup", "flip", "frontflip", "jump"].includes(s));
      if (this.canGetUp) this.skills.push("getup");
      if (this.canFlip) this.skills.push("flip");
      if (this.canFrontFlip) this.skills.push("frontflip");
      if (this.canJump) this.skills.push("jump");
      this.commandRange = found?.commandRange || { speed: [0, 0], turn: [0, 0] };
      const nHidden = found?.nHidden || cfg.nHidden, motorPool = found?.motorPool || (found ? 1 : cfg.motorPool);
      this.cfg = { ...cfg, nHidden, motorPool, nMotor: cfg.motorNames.length * motorPool,
                   motorNames: cfg.motorNames.flatMap(n => Array(motorPool).fill(n)) };
      if (other && !fresh) this.reset();
    }

    // Limb sizes, factors around 1: { height, legs, arms, trunk, width }; what is missing is 1, and null is all 1.
    // The body starts again with the same brain and what it has learned. Its parts, joints and engine are new ones.
    get shape() { return { ...this.sizes }; }
    set shape(shape) {
      const next = shapeOf(shape), { brainKey, assist } = this;
      if (SHAPES.every(({ key }) => next[key] === this.sizes[key])) return;
      const brain = this.learnedBrain();
      this.sizes = next;
      this.setBody(this.bodyKey, brain);
      this.brainKey = brainKey;
      this.assist = assist;
    }

    // The generated map: null on flat ground, else { map, seed, ...settings }. Set it to a name, such an object or
    // its short text; without a seed it gets a new one. The body starts again on the level spot of the new map.
    get map() { return this.land && { ...this.land }; }
    set map(map) {
      const next = mapOf(map);
      if (next && next.seed === null) next.seed = newSeed();
      if (mapText(next) === mapText(this.land)) return;
      this.land = next;
      this.ground = next && groundOf(next);
      this.reset();
    }
    newMap() { if (this.land) this.map = { ...this.land, seed: newSeed() }; }

    // Without an argument, repeat the same life.
    reset(seed = this.seed) {
      this.seed = seed >>> 0;
      this.applyWorld();
      this.engine.setFloor(this.floorTilt);
      this.engine.reset(this.seed);
      this.frame = null;
      this.publish();
    }

    // Obstacles of the page: kind is log, step, stone or crate. The size comes from the seed and the place,
    // or is given as in s.obstacles. A reset leaves only the strewn ones.
    addObstacle(kind, x, z, { size } = {}) {
      const o = this.engine.addObstacle(kind, x, z, Math.imul(this.seed, 31) ^ Math.imul(Math.round(x * 1000), 7919) ^ Math.round(z * 1000), size);
      this.showObstacles();
      return o;
    }
    moveObstacle(i, x, z) {
      if (!this.obstacles[i]) return;
      this.engine.moveObstacle(i, x, z);
      this.showObstacles();
    }
    removeObstacle(i) {
      this.engine.removeObstacle(i);
      this.showObstacles();
    }
    clearObstacles() {
      for (let i = this.engine.obs.n - 1; i >= 0; i--) this.engine.removeObstacle(i);
      this.showObstacles();
    }
    showObstacles() {
      const { obs } = this.engine, list = this.obstacles;
      if (this.shownObstacles !== obs.change) {
        this.shownObstacles = obs.change;
        list.length = 0;
        for (let o = 0; o < obs.n; o++) {
          const shape = ["sphere", "capsule", "box"][obs.shape[o]];
          list.push({ kind: obs.kind[o], shape, size: [...obs.size.subarray(3 * o, 3 * o + { sphere: 1, capsule: 2, box: 3 }[shape])],
                      pos: [0, 0, 0], quat: [0, 0, 0, 1], mass: obs.mass[o] });
        }
      }
      for (let o = 0; o < obs.n; o++) {
        for (let r = 0; r < 3; r++) list[o].pos[r] = obs.pos[3 * o + r];
        for (let r = 0; r < 4; r++) list[o].quat[r] = obs.quat[4 * o + r];
      }
    }

    // Height of the ground, for drawing it.
    heightAt(x, z) { return this.engine.heightAt(x, z); }

    // Poke a part: impulse in N s at a point of the world.
    push(part, point, impulse) { this.engine.push((this.body.parts[part] || this.body.pack).link, point, impulse); }

    // Take hold of a part, or of a crate in s.obstacles, at a point of the world and keep it there with a damped
    // spring until letGo or a reset. While the body is held it cannot fall or start to get up.
    grab(part, point) { this.engine.grab((this.body.parts[part] || this.body.pack).link, point); }
    grabObstacle(i, point) { this.engine.grab(0, point, i); }
    holdAt(point) { this.engine.hand.to.set(point); }
    letGo() { this.engine.grab(); }

    // The held point as it is now and where it is pulled to, or null.
    get held() {
      const { hand, rot, pos, base, obs } = this.engine, { at, crate, link } = hand;
      if (!hand.on) return null;
      const own = crate < 0, R = own ? rot : obs.rot, w = 9 * (own ? link : crate), k = 3 * (own ? link : crate);
      const point = [0, 1, 2].map(r => (own ? base[r] + pos[k + r] : obs.pos[k + r]) + R[w + 3 * r] * at[0] + R[w + 3 * r + 1] * at[1] + R[w + 3 * r + 2] * at[2]);
      return { point, to: [...hand.to], obstacle: crate };
    }

    // A short strong push on the trunk; strength 1 changes the body's velocity by kickSize m/s.
    kick([x, y, z], strength = 0.5) {
      const n = strength * this.body.kickSize / (Math.hypot(x, y, z) || 1);
      this.engine.shove(x * n, y * n, z * n);
    }

    // Start getting up now; without effect while standing.
    getUp() { if (this.canGetUp && this.engine.life.fell) this.engine.env.getUp = true; }

    // Back to the weights it was born with.
    forget() {
      this.engine.unlearn();
      this.publish();
    }
    // The brain cannot know what a situation is called; the page can write it down here.
    nameMemory(id, name) {
      const memory = this.engine.habit.places.find(p => p.id === id);
      if (memory) memory.name = String(name);
      this.publish();
    }
    // The brain with what it has learned here, to be saved or given to another BodySim.
    learnedBrain() {
      const { gain, places, now } = this.engine.habit, { learned, ...brain } = this.brain || {};
      const delay = this.engine.fore.ticks * this.body.dtTick;
      if (!this.canLearn || !(gain[0] || gain[1] || places.length > 1 || delay)) return this.brain && brain;
      const memories = places.map((p, n) => ({ ...p, gain: n === now ? [...gain] : p.gain, feel: Array.from(p.feel, v => +v.toFixed(4)) }));
      return { ...brain, learned: { memories, current: places[now].id, ...(delay && { delay }) } };
    }
    // The same body in the same world and life, but with the weights it was born with and never learning.
    twin() {
      const { learned, ...born } = this.brain || {}, twin = new BodySim(this.brain && born, { body: this.bodyKey, seed: this.seed, spikeCost: this.spikeCost, pushes: this.pushes, shape: this.sizes });
      for (const { key } of SETTINGS) twin[key] = this[key];
      for (const key of ["gravity", "floorTilt", "throttle", "assist", "autoGetUp", "eyes"]) twin[key] = this[key];
      twin.land = this.land;
      twin.ground = this.ground;
      Object.assign(twin.command, this.command);
      twin.reset();
      return twin;
    }

    // Stop, flip and walk on as ordered; in a run of about 2.4 m/s or more, with a brain for it, flip forwards and run on.
    // Says whether it will: not while down, held or already at it.
    flip() {
      const { life, env } = this.engine;
      if (!this.canFlip || life.fell || this.held || env.startFlip || env.jumpHold || this.flipping() || this.jumping()) return false;
      if (!this.brain.flip && !this.frontflipNow()) return false;
      return env.startFlip = true;
    }
    // Whether s.flip() would be a front flip now.
    frontflipNow() {
      return this.canFrontFlip && this.engine.forwards();
    }
    // Gather for a jump while true, and jump when it becomes false: the longer, the higher. Says whether it will.
    jumpHold(on) {
      const { life, env } = this.engine;
      this.jumpTicks = 0;
      if (!on || env.jumpHold) return env.jumpHold = !!on;
      if (!this.canJump || life.fell || this.held || env.startFlip || this.flipping() || this.jumping()) return false;
      return env.jumpHold = true;
    }
    // The same in one call; height from 0 to 1, the highest this body can.
    jump(height = 1) {
      if (this.engine.env.jumpHold || !this.jumpHold(true)) return false;
      this.jumpTicks = Math.max(Math.round(Math.min(Math.max(height, 0), 1) * this.engine.jumpGather() / this.body.dtTick), 1);
      return true;
    }
    jumping() { return ["gathering", "leaving", "air", "landing"].includes(this.engine.life.jump); }
    flipping() { return ["slowing", "ready", "air", "landing"].includes(this.engine.life.flip); }

    // Settings of the page, held within their limits.
    applyWorld() {
      const x = {};
      for (const { key, min, max, value } of SETTINGS) {
        const v = Number(this[key]);
        x[key] = Number.isFinite(v) ? Math.min(Math.max(v, min), max) : value;
      }
      const { env, strew } = this.engine, { clutter: strewn, tall, stairs } = env;
      this.engine.setWorld({ ...x, cargo: x.load, obstacles: x.clutter, gravity: this.gravity, ground: this.ground });
      if (x.clutter !== strewn || x.tall !== tall || x.stairs !== stairs) strew(this.seed); // ahead of where the body is now
      this.showPack(x.load);
    }

    // The pack is the last part, and only there while something is carried.
    showPack(kg) {
      const { pack } = this.engine, last = this.parts.at(-1);
      if (last.role !== "cargo") {
        if (!kg) return;
        this.parts.push({ shape: "box", size: [0, 0, 0], role: "cargo", side: 0, pos: [0, 0, 0], quat: [0, 0, 0, 1], kg: 0 });
      } else if (!kg) {
        this.parts.pop();
        return;
      }
      const part = this.parts.at(-1);
      part.kg = kg;
      pack.half.forEach((v, r) => { part.size[r] = v; });
    }

    step() {
      const e = this.engine, { env, life } = e, { command, body: cfg } = this;
      const bumps = env.terrain;
      this.applyWorld();
      env.autoGetUp = this.autoGetUp;
      env.learning = !!this.learning;
      env.eyes = !!this.eyes;
      if (env.learning && this.canLearn && e.habit.normal === null) {
        this.rehearse ||= rehearse(cfg, this.brain);
        e.habit.normal = this.rehearse(40) ?? null;
      } else if ((env.learning || e.fore.ticks > 0) && this.canLearn && e.fore.model === null) { // then what it will feel next
        this.foresee ||= rehearse(cfg, this.brain, foresight);
        e.fore.model = this.foresee(40) ?? null;
      }
      env.spikeCost = Math.max(Number(this.spikeCost) || 0, 0);
      env.pushes = this.pushes ? 1 : 0;
      env.numb = this.throttle === "numb";
      env.assist = Math.min(Math.max(Number(this.assist) || 0, 0), 1);
      const orders = e.own.byOrder && command; // an evolved animal takes none
      env.speed = orders ? Math.max(command.speed, Math.min(this.commandRange.speed[0], 0)) : 0; // backwards only for a brain that says it can
      env.turn = orders ? command.turn : 0;
      const turn = this.floorTilt - env.tilt; // the floor cannot jump
      if (turn) e.setFloor(env.tilt + Math.min(Math.max(turn, -0.01), 0.01));
      if (e.obs.n > 0 && (turn || bumps !== env.terrain)) e.resettle();
      const wasUp = !life.fell;
      e.tick(this.silent);
      if (this.jumpTicks > 0 && --this.jumpTicks === 0) env.jumpHold = false;
      const thinks = (wasUp || life.rising) && !this.silent, { net } = e;
      this.publish();
      const { T, dtTick } = cfg, blank = (n, Kind) => new Kind(T * n);
      // the second brain may have other numbers of neurons: show what fits the rows
      const copy = (a, n, Kind) => {
        if (!thinks) return blank(n, Kind);
        const m = a.length / T, out = blank(n, Kind);
        if (m === n) return a.slice();
        for (let t = 0; t < T; t++) out.set(a.subarray(t * m, t * m + Math.min(m, n)), t * n);
        return out;
      };
      this.frame = {
        inSpk: copy(e.inSpk, cfg.nIn, Uint8Array),
        hidSpk: copy(net.hidSpk, this.cfg.nHidden, Uint8Array), hidV: copy(net.hidV, this.cfg.nHidden, Float32Array),
        motSpk: copy(net.motSpk, this.cfg.nMotor, Uint8Array),
        rate: thinks ? life.tickSpikes / ((net.H + net.M) * dtTick) : 0,
        cost: wasUp || this.canGetUp ? { base: life.base, spikes: life.spikeCost, effort: life.effort } : { base: 0, spikes: 0, effort: 0 },
        fell: wasUp && life.fell,
        push: life.pushed ? { part: this.kickPart, point: [...e.push0.point], impulse: [...e.push0.impulse] } : null,
      };
      return this.frame;
    }

    // Within 3 s after a kick, while the body leans, rolls or drifts sideways a lot.
    recovering() {
      const { life, vel, rot } = this.engine, ahead = Math.hypot(rot[0], rot[6]) || 1;
      if (life.fell || life.time - life.kickTime > 3) return false;
      const roll = (vel[0] * rot[0] + vel[2] * rot[6]) / ahead, side = (vel[5] * rot[0] - vel[3] * rot[6]) / ahead;
      return life.tilt > 0.3 || Math.abs(roll) > 1.5 || Math.abs(side) > 0.4;
    }

    // Copy the engine's state into the objects that the page reads.
    publish() {
      const e = this.engine, { base, rot, pos, life, env, obs } = e, { links, parts } = this.body;
      e.pose();
      const place = (out, link, [x, y, z]) => {
        for (let r = 0; r < 3; r++) {
          const w = 9 * link + 3 * r;
          out[r] = base[r] + pos[3 * link + r] + rot[w] * x + rot[w + 1] * y + rot[w + 2] * z;
        }
      };
      const m = new Array(9);
      parts.forEach((p, i) => {
        place(this.parts[i].pos, p.link, p.at);
        for (let r = 0; r < 3; r++) {
          const w = 9 * p.link + 3 * r;
          for (let c = 0; c < 3; c++) m[3 * r + c] = rot[w] * p.turn[c] + rot[w + 1] * p.turn[3 + c] + rot[w + 2] * p.turn[6 + c];
        }
        toQuat(m, this.parts[i].quat);
      });
      const bag = this.parts[parts.length];
      if (bag) {
        place(bag.pos, this.body.pack.link, e.pack.at);
        for (let k = 0; k < 9; k++) m[k] = rot[9 * this.body.pack.link + k];
        toQuat(m, bag.quat);
      }
      this.joints.forEach((j, n) => {
        const i = n + 1;
        for (let r = 0; r < 3; r++) j.pos[r] = base[r] + pos[3 * i + r];
        j.angle = e.q[i];
        j.target = e.target[i];
        j.load = links[i].kd ? Math.min(Math.abs(e.torque[i]) / links[i].max, 1) : 0;
      });
      this.showObstacles();
      this.contacts.length = 0;
      for (let c = 0; c < e.touching(); c++) {
        const force = e.force[c] + (obs.n > 0 ? e.knock[c] : 0);
        if (force <= 0) continue;
        const spot = this.spots[c], [link, x, y, z, r] = e.spots.subarray(7 * c, 7 * c + 5);
        place(spot.pos, link, [x, y, z]);
        const [dx, dz] = this.ground ? e.slopeAt(spot.pos[0], spot.pos[2]) : [0, 0], n = 1 / Math.sqrt(1 + dx * dx + dz * dz);
        spot.pos[0] -= r * (this.ground ? -dx * n : env.nx);
        spot.pos[1] -= r * (this.ground ? n : env.ny);
        if (this.ground) spot.pos[2] += r * dz * n;
        spot.force = force;
        this.contacts.push(spot);
      }
      for (let r = 0; r < 3; r++) {
        let sum = 0;
        for (let i = 0; i < links.length; i++) sum += e.mass[i] * e.mid[3 * i + r];
        this.com[r] = base[r] + sum / (e.totalMass + e.cargo());
      }
      const rays = this.body.eyes && this.eyes && !env.numb ? this.body.eyes.rays : [];
      this.sight.length = rays.length;
      rays.forEach(({ row, column }, n) => {
        const ray = this.sight[n] ||= { from: [0, 0, 0], to: [0, 0, 0], value: 0, row, column };
        for (let r = 0; r < 3; r++) { ray.from[r] = e.sight.from[r]; ray.to[r] = e.sight.to[3 * n + r]; }
        ray.value = e.sight.value[n];
      });
      this.floor.tilt = env.tilt;
      this.floor.point[0] = base[0];
      this.floor.point[1] = this.ground ? e.heightAt(base[0], base[2]) : (env.level - base[0] * env.nx) / env.ny;
      // learned.changed: by which share the weights that learn differ from birth, on average; error: m/s that it
      // feels too slow (or, below 0, too fast) over the last seconds; active: false in the pauses
      const { habit } = e, { gain } = habit;
      this.learned.changed = (Math.abs(Math.exp(gain[0]) - 1) + Math.abs(Math.exp(gain[1]) - 1)) / 2;
      this.learned.gain[0] = Math.exp(gain[0]);
      this.learned.gain[1] = Math.exp(gain[1]);
      this.learned.error = this.canLearn ? habit.error : 0;
      this.learned.seconds = habit.seconds;
      this.learned.delay = Math.round(1000 * e.fore.ticks * this.body.dtTick); // ms by which it has learned that its senses are late
      this.learned.canLead = !!e.fore.model; // it has found out what it will feel next
      const { memories } = this.learned;
      memories.length = habit.places.length;
      habit.places.forEach((p, n) => {
        const g = n === habit.now ? gain : p.gain, m = memories[n] ||= {};
        m.id = p.id; m.name = p.name; m.seconds = p.seconds; m.visits = p.visits;
        m.changed = (Math.abs(Math.exp(g[0]) - 1) + Math.abs(Math.exp(g[1]) - 1)) / 2;
      });
      this.learned.current = habit.places[habit.now]?.id ?? 0;
      this.learned.checking = habit.checking;
      this.learned.event = habit.event;
      this.learned.canRemember = !!habit.normal;
      this.learned.active = !!this.learning && this.canLearn && habit.resting <= 0 && !life.fell && Math.abs(env.speed) >= 0.3;
      Object.assign(this.state, { time: life.time, alive: !life.fell || this.canGetUp,
                                  cause: life.fell && !this.canGetUp ? "fell" : null, down: life.fell, falls: life.falls,
                                  getUps: life.getUps, longest: life.longest,
                                  distance: life.distance, spikes: life.spikes, tilt: life.tilt,
                                  kicksSurvived: life.kicks, recovering: this.recovering(), skill: life.rising ? "getup" : this.flipping() && life.flip !== "slowing" ? "flip" : e.inJump() ? "jump" : "move",
                                  flip: life.flip, flipKind: life.flipWay < 0 ? "front" : "back", flips: life.flips, flipsLanded: life.flipsLanded,
                                  // charge: how long it was held, 0..1; jumpHeight: metres of the lowest foot above the ground, of the last jump and the best landed one
                                  jump: life.jump, charge: this.jumping() ? life.held : 0, jumpHeight: life.high, jumpBest: life.highest, jumps: life.jumps, jumpsLanded: life.jumpsLanded });
      this.state.climbed = this.ground ? this.floor.point[1] : 0; // metres above the start
    }
  }

  window.BodySim = BodySim;
  window.BodyTrainer = BodyTrainer;
})();

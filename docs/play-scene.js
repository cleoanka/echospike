// The ground that Play runs on, kept apart from the controls so that another scene can take its place.
// A scene is one object with these parts, and ui-play.js knows nothing else about it:
//   label        its name
//   world        settings of the body's world: terrain, friction, wind, floorTilt and so on
//   build(sim)   called after every restart, to put things on the ground with sim.addObstacle
//   tick(sim)    called after every step of the physics
//   look(sim)    extra options for the drawing, passed on to BodyView.draw
(() => {
  "use strict";

  window.PLAY_SCENE = {
    label: "Open ground",
    world: { terrain: 0, friction: 1, wind: 0, floorTilt: 0, load: 0, clutter: 0, strength: 1, sag: 0 },
    build() {},
    tick() {},
    look: () => ({}),
  };
})();

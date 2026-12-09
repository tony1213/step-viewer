import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { orbitAbout, rotateRadPerPixel, uprightQuaternion } from '../src/viewer/orbit';

const H = 800; // viewport height in CSS pixels
const k = rotateRadPerPixel(H);

/** Camera 10 in front of the origin on +Z, looking at it with +Y up. */
function rig() {
  const camera = new THREE.PerspectiveCamera(35, 1.5, 0.1, 1000);
  camera.position.set(0, 0, 10);
  camera.lookAt(0, 0, 0);
  camera.updateMatrixWorld();
  return { camera, target: new THREE.Vector3() };
}

const close = (a: THREE.Vector3, b: THREE.Vector3, digits = 9) => {
  expect(a.x).toBeCloseTo(b.x, digits);
  expect(a.y).toBeCloseTo(b.y, digits);
  expect(a.z).toBeCloseTo(b.z, digits);
};
const screenUp = (q: THREE.Quaternion) => new THREE.Vector3(0, 1, 0).applyQuaternion(q);

describe('orbitAbout', () => {
  it('turns the same way OrbitControls did: dragging right swings the camera left, dragging down swings it up', () => {
    const a = rig();
    orbitAbout(a.camera, a.target, a.target, 50, 0, k);
    expect(a.camera.position.x).toBeLessThan(0);
    expect(a.camera.position.y).toBeCloseTo(0, 9);
    const b = rig();
    orbitAbout(b.camera, b.target, b.target, 0, 50, k);
    expect(b.camera.position.y).toBeGreaterThan(0);
    expect(b.camera.position.x).toBeCloseTo(0, 9);
  });

  it('turns 324° for a drag as long as the viewport is tall', () => {
    const { camera, target } = rig();
    for (let i = 0; i < 100; i++) orbitAbout(camera, target, target, 0, H / 100, k);
    const a = THREE.MathUtils.degToRad(324);
    close(camera.position, new THREE.Vector3(0, Math.sin(a), Math.cos(a)).multiplyScalar(10));
    close(target, new THREE.Vector3());
  });

  it('rolls over the top instead of stopping there', () => {
    const { camera, target } = rig();
    orbitAbout(camera, target, target, 0, (2 * Math.PI) / 3 / k, k);
    // 120° up: above and behind the target, upside down
    close(camera.position, new THREE.Vector3(0, Math.sin((2 * Math.PI) / 3), Math.cos((2 * Math.PI) / 3)).multiplyScalar(10));
    close(camera.up, new THREE.Vector3(0, -0.5, -Math.sqrt(3) / 2));
  });

  it('keeps the pivot in place on screen and the camera looking at the target from the same distance', () => {
    const { camera, target } = rig();
    const pivot = new THREE.Vector3(2, -1, 3);
    const before = pivot.clone().project(camera);
    const toPivot = camera.position.distanceTo(pivot);
    orbitAbout(camera, target, pivot, 37, -22, k);
    orbitAbout(camera, target, pivot, -180, 95, k);
    expect(target.length()).toBeGreaterThan(0.5); // the target turned about the pivot too
    close(pivot.clone().project(camera), before);
    expect(camera.position.distanceTo(pivot)).toBeCloseTo(toPivot, 9);
    expect(camera.position.distanceTo(target)).toBeCloseTo(10, 9);
    const ahead = camera.getWorldDirection(new THREE.Vector3());
    expect(ahead.dot(target.clone().sub(camera.position).normalize())).toBeCloseTo(1, 9);
  });

  it('leaves camera.up such that lookAt(target), as in OrbitControls.update, keeps the orientation', () => {
    const { camera, target } = rig();
    orbitAbout(camera, target, new THREE.Vector3(1, 2, 0), 400, 250, k);
    const q = camera.quaternion.clone();
    expect(camera.up.dot(camera.getWorldDirection(new THREE.Vector3()))).toBeCloseTo(0, 9);
    camera.lookAt(target);
    expect(Math.abs(camera.quaternion.dot(q))).toBeCloseTo(1, 9);
  });
});

describe('uprightQuaternion', () => {
  // up axis +Z, front -Y, as in viewer.ts FRONT_OF
  const up = new THREE.Vector3(0, 0, 1);
  const front = new THREE.Vector3(0, -1, 0);

  it('looks from the given direction with the up axis at the top of the screen', () => {
    const dir = new THREE.Vector3(1, -1, 1).normalize();
    const q = uprightQuaternion(dir, up);
    close(new THREE.Vector3(0, 0, 1).applyQuaternion(q), dir);
    const top = screenUp(q);
    expect(top.dot(dir)).toBeCloseTo(0, 9);
    expect(top.clone().cross(up).dot(dir)).toBeCloseTo(0, 9); // screen-up lies in the plane of up and dir
    expect(top.dot(up)).toBeGreaterThan(0);
    close(screenUp(uprightQuaternion(front, up)), up);
  });

  it('shows the top view with the front at the bottom of the screen', () => {
    // viewDirection('top') leans 1e-3 towards the front, so screen-up leans as much
    const q = uprightQuaternion(up.clone().addScaledVector(front, 1e-3).normalize(), up);
    close(screenUp(q), front.clone().negate(), 2);
  });
});

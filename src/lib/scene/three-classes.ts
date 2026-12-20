// The three classes scene capture and video export construct, for their dynamic imports: an
// import() of three/webgpu itself asks for its whole namespace, which keeps every export of
// three (0.23 MB minified more than a scene uses) in a bundle, where importing this module keeps these three.
export { OrthographicCamera, PerspectiveCamera, Vector2, Vector3 } from 'three/webgpu'

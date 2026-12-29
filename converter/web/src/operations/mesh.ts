// 3D models converted with three.js, as the Raycast extension's model worker
// does it. The files the model refers to (materials, textures, buffers) come
// with it instead of from its folder, and the browser decodes the textures.
import { LoadingManager, Material, Mesh, MeshStandardMaterial, type MeshPhongMaterial, type Object3D } from "three";
import { OBJLoader } from "three/addons/loaders/OBJLoader.js";
import { MTLLoader } from "three/addons/loaders/MTLLoader.js";
import { STLLoader } from "three/addons/loaders/STLLoader.js";
import { FBXLoader } from "three/addons/loaders/FBXLoader.js";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { USDLoader } from "three/addons/loaders/USDLoader.js";
import { MeshoptDecoder } from "three/addons/libs/meshopt_decoder.module.js";
import { OBJExporter } from "three/addons/exporters/OBJExporter.js";
import { STLExporter } from "three/addons/exporters/STLExporter.js";
import { GLTFExporter } from "three/addons/exporters/GLTFExporter.js";
import { USDZExporter } from "three/addons/exporters/USDZExporter.js";
import { unzipSync } from "fflate";
import { fbx } from "../../../raycast/src/fbx.ts";
import type { ModelFormat } from "./types.ts";

const maxBytes = 512 * 1024 * 1024;
const missing = "A texture or buffer is missing. Choose it together with the model.";
const types: Record<ModelFormat, string> = {
  glb: "model/gltf-binary",
  obj: "model/obj",
  stl: "model/stl",
  fbx: "application/octet-stream",
  usdz: "model/vnd.usdz+zip",
};

// A reference is found by its file name among the files given with the
// model. Anything else (a web address, a missing file) is refused, so a
// model never makes the browser fetch from elsewhere.
function resources(files: File[]) {
  const byName = new Map(files.slice(1).map((file) => [file.name.toLowerCase(), file]));
  const urls: string[] = [];
  let budget = maxBytes;
  /** The file a reference names, if it was given. */
  function local(url: string, allowed: RegExp) {
    const name = decodeURIComponent(url).replaceAll("\\", "/");
    if (!allowed.test(name) || /^[a-z][a-z\d+.-]+:\/\//i.test(name))
      throw new Error("A model refers to an unsupported resource.");
    const file = byName.get(name.split("/").pop()!.toLowerCase());
    if (file && (budget -= file.size) < 0) throw new Error("The referenced 3D assets are too large.");
    return file;
  }

  let pending: Promise<void> = Promise.resolve();
  let failed = false;
  const manager = new LoadingManager();
  manager.onStart = () => {
    pending = new Promise((done) => {
      manager.onLoad = done;
    });
  };
  manager.onError = () => {
    failed = true;
  };
  manager.setURLModifier((url) => {
    if (/^(data|blob):/i.test(url)) return url;
    const file = local(url, /\.(bin|png|jpe?g)$/i);
    if (!file) throw new Error(missing);
    const type = /\.bin$/i.test(file.name)
      ? "application/octet-stream"
      : /\.png$/i.test(file.name)
        ? "image/png"
        : "image/jpeg";
    const object = URL.createObjectURL(new Blob([file], { type }));
    urls.push(object);
    return object;
  });
  return {
    manager,
    local,
    async loaded() {
      await pending;
      if (failed) throw new Error(missing);
    },
    release() {
      for (const url of urls) URL.revokeObjectURL(url);
    },
  };
}

function checkPackage(bytes: Uint8Array) {
  let size = 0;
  // Read the entries' sizes and methods only: the filter keeps none of them.
  unzipSync(bytes, {
    filter({ originalSize, compression }) {
      size += originalSize;
      if (size > maxBytes || compression !== 0) throw new Error("Use an uncompressed USDZ package under 512 MB.");
      return false;
    },
  });
}

async function load(files: File[], { manager, local, loaded }: ReturnType<typeof resources>, signal: AbortSignal) {
  const [model] = files;
  if (model.size > maxBytes) throw new Error("Choose a 3D model under 512 MB.");
  const ext = /\.[^.]*$/.exec(model.name)?.[0].toLowerCase();
  const data = await model.arrayBuffer();
  const bytes = new Uint8Array(data);
  signal.throwIfAborted();
  let scene: Object3D;
  switch (ext) {
    case ".obj": {
      const loader = new OBJLoader(manager);
      const text = new TextDecoder().decode(bytes);
      const library = /^\s*mtllib\s+([^\r\n]+)/im.exec(text)?.[1].trim();
      if (library) {
        // Without its materials, the model keeps its shape.
        const mtl = local(library, /\.mtl$/i);
        if (mtl) loader.setMaterials(new MTLLoader(manager).parse(await mtl.text(), ""));
      }
      scene = loader.parse(text);
      break;
    }
    case ".stl": {
      const geometry = new STLLoader(manager).parse(data);
      scene = new Mesh(geometry, new MeshStandardMaterial({ vertexColors: geometry.hasAttribute("color") }));
      break;
    }
    case ".fbx": {
      scene = new FBXLoader(manager).parse(data, "");
      const units = Number(scene.userData.unitScaleFactor);
      if (Number.isFinite(units) && units > 0) scene.scale.multiplyScalar(units / 100);
      break;
    }
    case ".gltf":
    case ".glb": {
      const gltf = await new GLTFLoader(manager).setMeshoptDecoder(MeshoptDecoder).parseAsync(data, "");
      scene = gltf.scene;
      scene.animations = gltf.animations;
      break;
    }
    case ".usd":
    case ".usda":
    case ".usdc":
    case ".usdz": {
      if (bytes[0] === 0x50 && bytes[1] === 0x4b) checkPackage(bytes);
      scene = await new Promise<Object3D>((done, fail) => new USDLoader(manager).parse(data, "", done, fail));
      break;
    }
    default:
      throw new Error("Choose an OBJ, STL, FBX, glTF, GLB or USD model.");
  }
  await loaded();
  return scene;
}

function standard(material: Material) {
  if (material instanceof MeshStandardMaterial) return material;
  const source = material as MeshPhongMaterial;
  return new MeshStandardMaterial({
    name: source.name,
    color: source.color ?? 0xffffff,
    map: source.map ?? null,
    normalMap: source.normalMap ?? null,
    vertexColors: source.vertexColors,
    side: source.side,
    opacity: source.opacity,
    transparent: source.transparent,
    roughness: 0.8,
    metalness: 0,
  });
}

function meshesOf(scene: Object3D) {
  const meshes: Mesh[] = [];
  scene.updateMatrixWorld(true);
  scene.traverse((node) => {
    if (!(node instanceof Mesh)) return;
    const geo = node.geometry;
    const position = geo.getAttribute("position");
    const count = geo.index?.count ?? position?.count ?? 0;
    if (count < 3 || count % 3 || !node.matrixWorld.elements.every(Number.isFinite))
      throw new Error("The model contains an incomplete mesh.");
    for (let i = 0; i < position.count; i++) {
      if (!Number.isFinite(position.getX(i) + position.getY(i) + position.getZ(i)))
        throw new Error("The model contains invalid coordinates.");
    }
    if (geo.index)
      for (let i = 0; i < count; i++)
        if (geo.index.getX(i) >= position.count) throw new Error("The model refers to missing vertices.");
    if (!geo.hasAttribute("normal")) geo.computeVertexNormals();
    node.material = Array.isArray(node.material) ? node.material.map(standard) : standard(node.material);
    meshes.push(node);
  });
  if (!meshes.length) throw new Error("This model has no 3D surfaces to convert.");
  return meshes;
}

/** `files` holds the model first, then the files it may refer to by name. */
export async function convertModel(files: File[], format: ModelFormat, signal: AbortSignal): Promise<Blob> {
  if (!files.length) throw new Error("Choose a 3D model.");
  const assets = resources(files);
  try {
    const scene = await load(files, assets, signal);
    const meshes = meshesOf(scene);
    signal.throwIfAborted();
    let output: BlobPart[];
    switch (format) {
      case "obj":
        output = [new OBJExporter().parse(scene)];
        break;
      case "stl":
        output = [new STLExporter().parse(scene, { binary: true })];
        break;
      case "fbx":
        output = [...fbx(meshes)];
        break;
      case "glb": {
        const result = await new GLTFExporter().parseAsync(scene, {
          binary: true,
          animations: scene.animations,
          onlyVisible: false,
        });
        if (!(result instanceof ArrayBuffer)) throw new Error("The model could not be saved as GLB.");
        output = [result];
        break;
      }
      case "usdz":
        output = [
          await new USDZExporter().parseAsync(scene, {
            animations: scene.animations,
            maxTextureSize: 4096,
            onlyVisible: false,
          }),
        ];
        break;
      default:
        throw new Error("Choose another 3D format.");
    }
    signal.throwIfAborted();
    return new Blob(output, { type: types[format] });
  } finally {
    assets.release();
  }
}

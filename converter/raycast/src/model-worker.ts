import { readFileSync, realpathSync, statSync } from "node:fs";
import { readFile, stat, writeFile } from "node:fs/promises";
import { dirname, extname, isAbsolute, relative, resolve, sep } from "node:path";
import { parentPort, workerData } from "node:worker_threads";
import { openPromise } from "yauzl";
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
import { fbx } from "./fbx.ts";
import { prepareModelImages } from "./model-images.ts";

const maxBytes = 512 * 1024 * 1024;
type Request = { path: string; target: string; type: string };

function resources(path: string) {
  const base = realpathSync(dirname(path));
  let budget = maxBytes;
  function local(url: string, allowed: RegExp) {
    const name = decodeURIComponent(url).replaceAll("\\", "/");
    const denied = "A model refers to a file outside its folder or to an unsupported resource.";
    if (!allowed.test(name) || /[:\p{Cc}]/u.test(name) || name.startsWith("/") || name.split("/").includes(".."))
      throw new Error(denied);
    const file = realpathSync(resolve(base, name));
    const key = relative(base, file);
    if (isAbsolute(key) || key.startsWith(".." + sep) || !allowed.test(file)) throw new Error(denied);
    const info = statSync(file);
    if (!info.isFile() || (budget -= info.size) < 0) throw new Error("The referenced 3D assets are too large.");
    return readFileSync(file);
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
    if (/^(data:|blob:nodedata:)/i.test(url)) return url;
    const bytes = local(url, /\.(bin|png|jpe?g)$/i);
    const mime = /\.bin$/i.test(url) ? "application/octet-stream" : /\.png$/i.test(url) ? "image/png" : "image/jpeg";
    return URL.createObjectURL(new Blob([new Uint8Array(bytes)], { type: mime }));
  });
  return {
    manager,
    local,
    async loaded() {
      await pending;
      if (failed) throw new Error("A texture or buffer is missing. Keep the model and its assets together.");
    },
  };
}

async function checkPackage(path: string) {
  const zip = await openPromise(path, { autoClose: false, strictFileNames: true });
  try {
    let size = 0;
    for await (const entry of zip.eachEntry()) {
      size += entry.uncompressedSize;
      if (size > maxBytes || entry.isEncrypted() || entry.compressionMethod !== 0)
        throw new Error("Use an uncompressed USDZ package under 512 MB.");
    }
  } finally {
    zip.close();
  }
}

async function load(path: string) {
  if ((await stat(path)).size > maxBytes) throw new Error("Choose a 3D model under 512 MB.");
  const ext = extname(path).toLowerCase();
  const { manager, local, loaded } = resources(path);
  const bytes = await readFile(path);
  const data = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
  let scene: Object3D;
  switch (ext) {
    case ".obj": {
      const loader = new OBJLoader(manager);
      const text = bytes.toString("utf8");
      const library = /^\s*mtllib\s+([^\r\n]+)/im.exec(text)?.[1].trim();
      if (library) {
        try {
          const mtl = local(library, /\.mtl$/i).toString("utf8");
          const folder = dirname(library);
          const materials = new MTLLoader(manager).parse(mtl, folder === "." ? "" : folder + "/");
          loader.setMaterials(materials);
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
        }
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
      if (bytes[0] === 0x50 && bytes[1] === 0x4b) await checkPackage(path);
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

async function convertModel({ path, target, type }: Request) {
  prepareModelImages();
  const scene = await load(path);
  const meshes = meshesOf(scene);
  let output: string | Uint8Array | Iterable<string>;
  switch (type) {
    case "obj":
      output = new OBJExporter().parse(scene);
      break;
    case "stl":
      output = new Uint8Array(new STLExporter().parse(scene, { binary: true }).buffer);
      break;
    case "fbx":
      output = fbx(meshes);
      break;
    case "glb": {
      const result = await new GLTFExporter().parseAsync(scene, {
        binary: true,
        animations: scene.animations,
        onlyVisible: false,
      });
      if (!(result instanceof ArrayBuffer)) throw new Error("The model could not be saved as GLB.");
      output = new Uint8Array(result);
      break;
    }
    case "usdz":
      output = await new USDZExporter().parseAsync(scene, {
        animations: scene.animations,
        maxTextureSize: 4096,
        onlyVisible: false,
      });
      break;
    default:
      throw new Error("Choose another 3D format.");
  }
  await writeFile(target, output, { flag: "wx" });
}

void convertModel(workerData).then(() => parentPort!.postMessage({ done: true }));

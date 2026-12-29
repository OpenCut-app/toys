import { Matrix3, Mesh, Vector3 } from "three";

// Static FBX 7.4. Bake each node's world transform, keeping shared control
// points and indexing the normals and UVs by polygon vertex. Positions are in
// metres (100 centimetres per unit), matching the glTF coordinate system.
export function* fbx(meshes: Mesh[]) {
  yield `; FBX 7.4.0 project file
; Created by OpenCut
FBXHeaderExtension:  {
\tFBXHeaderVersion: 1003
\tFBXVersion: 7400
\tCreator: "OpenCut"
}
GlobalSettings:  {
\tVersion: 1000
\tProperties70:  {
\t\tP: "UpAxis", "int", "Integer", "",1
\t\tP: "UpAxisSign", "int", "Integer", "",1
\t\tP: "FrontAxis", "int", "Integer", "",2
\t\tP: "FrontAxisSign", "int", "Integer", "",-1
\t\tP: "CoordAxis", "int", "Integer", "",0
\t\tP: "CoordAxisSign", "int", "Integer", "",1
\t\tP: "UnitScaleFactor", "double", "Number", "",100
\t}
}
Documents:  {
\tCount: 1
\tDocument: 1, "Scene", "Scene" {
\t\tRootNode: 0
\t}
}
Definitions:  {
\tVersion: 100
\tCount: ${meshes.length * 2}
\tObjectType: "Model" {
\t\tCount: ${meshes.length}
\t}
\tObjectType: "Geometry" {
\t\tCount: ${meshes.length}
\t}
}
Objects:  {
`;
  const point = new Vector3();
  for (const [index, mesh] of meshes.entries()) {
    const geometry = mesh.geometry;
    const id = 100 + 2 * index;
    const name = mesh.name.replace(/[^\w .-]/g, "_") || "Mesh" + index;
    const position = geometry.getAttribute("position");
    const normal = geometry.getAttribute("normal");
    const uv = geometry.getAttribute("uv");
    const count = geometry.index?.count ?? position.count;
    const matrix = new Matrix3().getNormalMatrix(mesh.matrixWorld);
    const mirrored = mesh.matrixWorld.determinant() < 0;
    function vertex(i: number) {
      const offset = mirrored ? i + 2 - 2 * (i % 3) : i;
      return geometry.index?.getX(offset) ?? offset;
    }
    yield `\tGeometry: ${id}, "Geometry::${name}", "Mesh" {
\t\tGeometryVersion: 124
`;
    yield* numbers("Vertices", position.count, 3, 2, (i) => {
      mesh.getVertexPosition(i, point).applyMatrix4(mesh.matrixWorld);
      return point.toArray().join(",");
    });
    yield* numbers("PolygonVertexIndex", count, 1, 2, (i) => String(i % 3 === 2 ? -vertex(i) - 1 : vertex(i)));
    const layers = uv ? ["Normal", "UV"] : ["Normal"];
    for (const layer of layers) {
      yield `\t\tLayerElement${layer}: 0 {
\t\t\tVersion: 101
\t\t\tName: "${layer}"
\t\t\tMappingInformationType: "ByPolygonVertex"
\t\t\tReferenceInformationType: "Direct"
`;
      if (layer === "Normal")
        yield* numbers("Normals", count, 3, 3, (i) =>
          point.fromBufferAttribute(normal, vertex(i)).applyNormalMatrix(matrix).toArray().join(","),
        );
      else yield* numbers("UV", count, 2, 3, (i) => uv.getX(vertex(i)) + "," + uv.getY(vertex(i)));
      yield "\t\t}\n";
    }
    yield "\t\tLayer: 0 {\n\t\t\tVersion: 100\n";
    for (const layer of layers)
      yield `\t\t\tLayerElement:  {
\t\t\t\tType: "LayerElement${layer}"
\t\t\t\tTypedIndex: 0
\t\t\t}
`;
    yield `\t\t}
\t}
\tModel: ${id + 1}, "Model::${name}", "Mesh" {
\t\tVersion: 232
\t\tShading: T
\t\tCulling: "CullingOff"
\t}
`;
  }
  yield "}\nConnections:  {\n";
  for (let i = 0; i < meshes.length; i++) {
    const id = 100 + 2 * i;
    yield `\tC: "OO",${id},${id + 1}\n\tC: "OO",${id + 1},0\n`;
  }
  yield "}\n";
}

// Avoid creating a second copy of the complete text for large meshes.
function* numbers(name: string, count: number, stride: number, indent: number, value: (i: number) => string) {
  const tabs = "\t".repeat(indent);
  let chunk = tabs + name + ": *" + count * stride + " {\n" + tabs + "\ta: ";
  for (let i = 0; i < count; i++) {
    if (i) chunk += ",";
    chunk += value(i);
    if (chunk.length > 65536) {
      yield chunk;
      chunk = "";
    }
  }
  yield chunk + "\n" + tabs + "}\n";
}

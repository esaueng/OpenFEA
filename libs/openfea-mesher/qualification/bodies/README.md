# Bodies that OpenZCAD built

32 exact bodies in the bytes of Remus's `serializeSolids` (an "arena document"),
as OpenZCAD holds them. Built on 2026-12-31 by OpenZCAD `920e9fdcd` with Remus
`05e5bd2c0`. They are test shapes and demo parts of OpenZCAD.

- `bodies.json` has for each body its unit, box and volume, and for each face
  its type, exact area, centre and OpenZCAD's name for it. The faces are in the
  order of the kernel, which is the order of the mesher's face numbers. A centre
  is that of the display triangles, so on a curved face it is a little off.
- `make-bodies.ts` built them. It runs in an OpenZCAD checkout, not here.
- `validation-cantilever` and `validation-plate` have the dimensions of the
  app's own validation cases, and `thick-pipe` (radii 10 and 20 mm, 60 mm long)
  is for the stresses of Lamé. The three `cavity-*` bodies have a void that no
  face opens to the outside.

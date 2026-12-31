# Bodies that OpenZCAD built

59 exact bodies in the bytes of Remus's `serializeSolids` (an "arena document"),
as OpenZCAD holds them, built with Remus `05e5bd2c0`. They are test shapes and
demo parts of OpenZCAD. Its command `pnpm build:mesher-bodies <folder>` builds
them and writes the same bytes on every run
([OpenZCAD #3426](https://github.com/esaueng/OpenZCAD/pull/3426)).

- `bodies.json` has for each body its unit, box and volume, and for each face
  its type, exact area, centre and OpenZCAD's name for it. The faces are in the
  order of the kernel, which is the order of the mesher's face numbers. A centre
  is that of the display triangles, so on a curved face it is a little off. The
  volume is the integral over the exact faces.
- `validation-cantilever` and `validation-plate` have the dimensions of the
  app's own validation cases, and `thick-pipe` (radii 10 and 20 mm, 60 mm long)
  is for the stresses of Lamé. The four `cavity-*` bodies have voids that no
  face opens to the outside.

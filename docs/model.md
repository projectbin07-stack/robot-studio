# Opening and checking a model

The viewer half of Robot Studio: open a robot description as it is, see it
in 3D, move its joints and read what urdf-inspector finds wrong with it.
Everything runs in the browser; nothing is uploaded. Validation: software
tests (xacro output compared with the official `xacro`, the bundled
examples opened in headless Chrome in CI); hardware does not apply here.

![The bundled studio_mecanum example in the light theme with base_link selected: tree, details, joint sliders and findings](img/live/model.png)

_Screenshot taken from the live site by the CI job `screenshots` (Pages
workflow) after the 1.0.0 deploy._

## Open a model

- **Drop** a URDF or xacro file, several files, a whole package folder or a
  `.zip` on the Model panel, or click it to choose files. **Open a folder…**
  picks a folder (browsers that support folder upload). Zips are read by the
  page's own zip reader (stored and deflate entries).
- When the drop holds several candidates, the best one opens (a
  `*.urdf.xacro` with a `<robot name=...>`); **File to open** switches.
- `package://name/...`, `$(find name)` and relative mesh paths resolve
  inside what you dropped, from each `package.xml`. A mesh that is not found
  is drawn as a magenta placeholder and reported as `mesh-missing` (a
  urdf-inspector check since its 0.2.0, fed by the page's file lookup).
- **Or an example:** studio_mecanum (written for this project, four xacro
  files, STL and OBJ meshes, illustrative), TurtleBot3 Burger (ROBOTIS,
  Apache-2.0), the ROS URDF tutorial robots (BSD-3-Clause) and
  ros2_control_demos RRBot (Apache-2.0), unmodified and attributed
  ([sources](../tests/corpus/SOURCES.md)).
- **xacro arguments** of the open file get a form; **Apply** re-expands.
  xacro is expanded in the page; what is and is not supported is in
  [xacro.md](xacro.md).

## The 3D view

three.js, Z up (REP 103). Drag to orbit, right-drag to pan, scroll to zoom,
click a part to select its link. The toolbar above the view:

| Control                   | What it does                                                    |
| ------------------------- | --------------------------------------------------------------- |
| Visual / Collision / Both | which geometry is drawn                                         |
| Frames                    | an axis triad at every link frame                               |
| Joint axes                | an arrow along each movable joint's axis, at the joint frame    |
| Centre of mass            | the whole robot's centre of mass at the current joint positions |
| Inertia                   | each link's inertia as a box ([below](#inertia-as-boxes))       |
| Fit view                  | frame the camera on the robot again                             |

Meshes: STL (binary and ASCII), OBJ (without `.mtl`) and COLLADA (`.dae`,
with colours and textures). Other formats are drawn as placeholders with a
finding.

### Inertia as boxes

**Inertia** draws, for every link that has one, the solid box of uniform
density with the link's mass and the link's moments of inertia: at the
centre of mass, turned onto the principal axes, in purple (the selected
link's in orange). Gazebo's inertia view draws the same box. The six
numbers of a tensor say little to the eye; a box can be held against the
link it belongs to.

| studio_mecanum: every box is its link                                                                                                                                                                                          | URDF tutorial robot: 0.001 kg m² for every link                                                                                                                                                                                                                                                                                            |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| ![studio_mecanum with the Inertia switch on: each purple box is the size of its link, and the details of base_link give its inertia as a box of 0.3 × 0.2 × 0.06 m, which is its collision box](img/inertia-mecanum-light.png) | ![The ROS URDF tutorial robot in the dark theme with the Inertia switch on: cubes of 35 cm for the 50 g parts of the gripper, cubes of 2.4 cm on the body and legs of 10 kg; the details of gripper_pole give a cube of 0.3464 m for a cylinder 2 cm thick and 20 cm long, and the finding inertia-implausible](img/inertia-r2d2-dark.png) |

For principal moments I1 ≤ I2 ≤ I3 and mass m, the sides are:

```text
a = sqrt(6 (I2 + I3 - I1) / m)    along the axis of I1: the longest
b = sqrt(6 (I1 + I3 - I2) / m)    along the axis of I2
c = sqrt(6 (I1 + I2 - I3) / m)    along the axis of I3: the shortest
```

Each side squared is twelve times the variance of the mass along that
side: how far the mass lies from the centre of mass in that direction,
squared and averaged. So:

- **A box about as large as the link** is an inertia that fits. A solid box
  is its own box. A solid cylinder of radius r is a square of side 1.73 r,
  as long as the cylinder. A solid sphere of radius r is a cube of side
  1.55 r.
- **A box far larger than the link** is an inertia that is too large for
  the mass. No body is shorter than its box divided by 1.73 (that would be
  all of its mass at its two ends), so a box more than 1.73 times as long
  as the link is the inertia of no body of the link's size. The usual
  causes: one number written for every link, a tensor in g cm² or kg mm²
  read as kg m², a mass in grams.
- **A box far smaller than the link** says that the mass sits close to the
  centre of mass. That may be so (a motor in a light shell). It is also how
  one number written for every link looks on a heavy link.
- **A box that is tilted against the link** comes from products of inertia
  or from an inertial origin that is turned. It is right for a part that is
  mounted at an angle, and wrong for a tensor that was computed in another
  frame.
- **No box** where a link has no inertial, no mass or no inertia, and where
  its tensor is the inertia of no body at all: a moment that is not
  positive, or one moment larger than the other two together. Apart from a
  link without an inertial, the findings say which (`missing-attribute`,
  `mass-nonpositive`, `inertia-not-pd`, `inertia-triangle`).

Below the view a sentence says how many links have a box and whose box is
the longest: a box of a metre on a small robot fills the view, and the
sentence says whose it is. The **Details** of a link give its box in
numbers (**Inertia as a box**), next to its shapes. The switch is kept in a
copied link.

What the boxes show on the bundled examples, whose files are unmodified:

| Example                    | Boxes                                                                                                                                                                                                                                                                                       |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| studio_mecanum, RRBot      | Every box is its link: a box is its own box, and a wheel of 4 cm radius is a square of 6.9 cm.                                                                                                                                                                                              |
| TurtleBot3 Burger          | Chassis and wheels fit. The wheel's box is 6.6 cm across for a wheel of 6.6 cm, as it is for a wheel with more of its mass at the rim than a solid disc has. The caster (5 g) and the LiDAR (114 g) have 0.001 kg m² for every moment: cubes of 1.1 m and 23 cm on parts of 3 cm and 11 cm. |
| URDF tutorial robot (R2D2) | Every link has 0.001 kg m² for every moment: cubes of 2.4 cm for the body and the legs of 10 kg each, cubes of 35 cm for the parts of the gripper of 50 g each.                                                                                                                             |

Limits. A box says how the mass is spread, not what the part looks like: a
hollow part has a larger box than a solid one of the same shape, and many
bodies share one box. The boxes are drawn over the robot and are not hidden
by it; **Fit view** does not count them and a click goes through them. A
box longer than 40 times the robot's radius is drawn that long and no
longer (the view ends not far beyond, and a tensor in other units can make
a box of any length): the sentence under the view says how many are, and
the numbers stay what they are. At phone width the sentence is left out
while a simulation runs (its readout and the sticks need the room). The
page does not say yet which boxes are
too large for their links: that is read off the picture (the checks
compare the moments of a link that has a single primitive shape with that
shape's, `inertia-implausible`).

How it is checked: `tests/inertiabox.test.js` has the boxes of the solids
whose inertia is known, 400 random boxes turned at random (the box comes
back on its axes, and the inertia of the box that is drawn is the tensor),
300 bodies of random point masses (each side squared is twelve times the
variance of the mass along it, and no side is more than 1.73 times the
body's extent), the tensors that give no box, and the boxes of the four
bundled examples. In CI, `browser-smoke.mjs --inertia` clicks the switch on
the page in both themes, once from a link that has it on:

- eight boxes and the sentence on studio_mecanum; switched off and on
  again, the view is the same pixel for pixel;
- a wheel turned by an eighth of a turn takes its box with it: the pixels
  that the boxes cover change, and they do not when nothing is turned;
- the selected link's box is the one in the colour of the selection, and
  the details give its size;
- in the builder, with real typing: the chassis's box is the chassis;
  twice the mass leaves the box and the picture as they were; a moment
  larger by 4 % gives a flatter box; a moment a hundred times larger gives
  none, and the sentence says so; moments of 1e200 kg m² give a cube of
  1e100 m, which is drawn as far as the view reaches (the whole view is
  tinted, the page logs no error); computed from the geometry again, the
  picture is what it was.

The handles scenario of the builder runs once more with the boxes drawn:
what a drag showed is the edited robot, pixel for pixel. (Tried once with
the boxes left out of the drag: 11,655 of 534,352 pixels differ, and the
scenario fails.)

## Panels

- **Kinematic tree:** links and joints as a tree. Click or press Enter to
  select; arrow keys move through it (see [keyboard](accessibility.md)).
- **Details:** for a link, its parent and child joints, the file and line
  it was defined in, its pose in the root frame at the current joint
  positions, mass, inertia (also [as a box](#inertia-as-boxes)) and every
  visual and collision; for a joint, its type, origin, axis, limits and
  mimic.
- **Joints:** one slider per movable joint within its limits (continuous
  joints ±π, prismatic joints in metres); mimic joints follow their source.
  The poses come from urdf-inspector's forward kinematics.
- **Findings:** urdf-inspector's 73 checks on the expanded model, sorted by
  severity, plus xacro errors and warnings and meshes the view could not
  read. Each names the file and line it came from (the file comes from
  urdf-inspector since 0.2.0) and selects its link or joint.
- **Expanded URDF:** the URDF the checks ran on, with a download button.

## Links, themes, phone

**Copy link** puts the example, xacro arguments, joint positions, selection,
view options, theme, an open simulation (world, route, settings) and a
rosbridge address in the URL; a link never connects to a robot by itself.
Files you opened yourself are never put in a link. **Theme** cycles
automatic, light and dark. Below 760 px the panels stack under the 3D view.

![studio_mecanum at phone width in the dark theme](img/live/phone.png)

## Large models

Performance budget (milestone 5): a generated package with 200 links and
200 binary STL meshes of 5100 triangles each (51.0 MB of meshes, a 51.2 MB
zip; `scripts/large-model.mjs`, not committed) must open in under 10 s in
the CI browser job, from handing the zip to the page until the model and
all its meshes are shown. Measured:

| Where                                                               | Open time |
| ------------------------------------------------------------------- | --------- |
| CI browser job, headless Chrome 157 on `ubuntu-latest`, SwiftShader | 2.81 s    |
| Development machine (Windows 11), headless Edge 158, SwiftShader    | 2.43 s    |

Every mesh is still loaded at once and there is no level of detail; a
model far beyond this budget will take proportionally longer.

## Limitations

- f-strings and set literals are not supported in `${}`, nor a few YAML
  features in files read by `xacro.load_yaml`
  ([xacro.md](xacro.md#not-supported-honest-list)).
- Floating and planar joints have no sliders (urdf-inspector's FK shows
  them at their origin).
- The camera is framed on rough bounds first and re-framed when the meshes
  have loaded; helper sizes use the rough size.

# Security policy

## Supported versions

Only the latest release and the version deployed on GitHub Pages receive fixes.

## Reporting a vulnerability

Please do not open a public issue for a security problem. Use the private
vulnerability reporting of this repository on GitHub (Security tab, "Report a
vulnerability"):
https://github.com/projectbin07-stack/robot-studio/security/advisories/new

Include what you found, how to reproduce it and the version or commit. This is
a spare-time project maintained by one person, so there is no guaranteed
response time.

## Scope

The web page is static. Apart from its own files (HTML, CSS, JavaScript, the
vendored urdf-inspector and three.js code and the bundled examples) it makes
no network requests and sends no data anywhere. Files, folders and zips you
drop are read inside the browser and never uploaded; textures a COLLADA file
names but that are not among your files are replaced by a built-in pixel, not
fetched. xacro `${}` expressions are parsed and evaluated by Robot Studio's own
interpreter for a fixed Python subset: there is no `eval` or `Function`, names
starting with `__` and attributes starting with `_` are rejected. Model names
and values are inserted as text, never as HTML. URL parameters are matched
against fixed lists or strict patterns; a dropped model is never put in a URL.

The XML readers accept only the five predefined entities and character
references and reject DTD internal subsets, so entity-expansion attacks do not
apply. The zip reader rejects ZIP64, encrypted entries and unknown methods,
and checks sizes and CRC-32. A very large or deeply recursive xacro file can
still make the page slow; it runs only in your own browser tab.

The CLI reads the files you name and the packages it finds next to them,
writes a file only with `-o`, reads the environment for `$(env)` like xacro,
and opens no network connections. On a terminal it writes out control
characters from a model's names instead of sending them.
`robot-studio studio` and `scripts/serve.js` serve the page on 127.0.0.1:
only the files the page consists of, and only to requests made to
`127.0.0.1`, `localhost` or `[::1]`. Do not expose them to a network.

A model, a recording, an archive or a link may come from someone else, and
is treated so:

- **Exported files.** Names from a model are data in everything a package
  export writes (the launch file, the RViz configuration, `package.xml`,
  file names inside the zip), and only mesh files are copied into a
  package ([docs/builder.md](docs/builder.md#names-in-exported-files)).
- **Recordings and live data.** Times, names, sizes, ranges and angles have
  limits, and a scan or a recording cannot occupy the page or the command
  line without end ([docs/ros2.md](docs/ros2.md#security)).
- **Driving.** What the page sends to `/cmd_vel` has a ceiling of 2 m/s and
  2π rad/s that no model can raise. It bounds what a file can make the page
  send; it is not a safe speed
  ([docs/ros2.md](docs/ros2.md#driving-cmd_vel-and-the-dead-man-switch)).
- **Archives.** An entry is unpacked to the size the archive gives for it
  and no further, and an archive of more text than is read (256 MiB) is
  refused before any of it is unpacked.
- **Settings** from a link or the command line are fields of a fixed list;
  a key such as `__proto__` or `constructor` is refused as unknown.

Fixed in 1.6.0, all found by reading Robot Studio's own code with such
files in mind (none was reported from outside, and none is known to have
been used): the package export ran Python from a robot's name on
`ros2 launch` and could copy any file the user could read into a package;
simulation settings from a link could change `Object.prototype` in the
page; one LiDAR scan with a huge range or angle could keep the page or the
command line busy for a very long time or without end; a wheel radius or
velocity limit in a model could raise the speed sent to a robot without
bound; the local server served the whole folder it ran from, to any
`Host`. Details in [CHANGELOG.md](CHANGELOG.md).

## Not a safety component

A clean report means none of the documented checks fired, not that the model
is correct. Verify joint limits, masses and frames on the real robot.

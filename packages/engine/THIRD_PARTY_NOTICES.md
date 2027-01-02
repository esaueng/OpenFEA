# Third-party notices

`@openfea/engine` is OpenFEA source code under the Apache License 2.0
(`LICENSE`), Copyright 2026 Esau Engineering. `lib/index.js` and
`lib/solver.wasm` contain no code of others, apart from the parts of the Rust
standard library in `solver.wasm`. `lib/mesher.wasm` contains what is listed
here.

## Remus

https://github.com/esaueng/remus, at the commit in `engineInfo.remusCommit`,
under the Apache License 2.0. From its NOTICE file:

> This product includes software developed by the brepkit contributors. This
> distribution contains modifications maintained by Esau Engineering.
>
> This product includes modified portions of Truck's truck-geometry package,
> developed by the Truck contributors (https://github.com/ricosjp/truck),
> distributed under the Apache License, Version 2.0.

## Rust standard library

https://github.com/rust-lang/rust, under MIT or Apache-2.0. It is used here
under the Apache License 2.0.

## Rust crates

From https://crates.io. Those that can be had under the Apache License 2.0 are
used under it. The licenses of the others follow. The build fails if a crate is
missing here.

| Crate | License |
| --- | --- |
| adler2 2.0.1 | 0BSD OR MIT OR Apache-2.0 |
| bitflags 2.13.2 | MIT OR Apache-2.0 |
| bumpalo 3.20.3 | MIT OR Apache-2.0 |
| cfg-if 1.0.4 | MIT OR Apache-2.0 |
| constant_time_eq 0.6.1 | CC0-1.0 OR MIT-0 OR Apache-2.0 |
| crc32fast 1.5.0 | MIT OR Apache-2.0 |
| crossbeam-deque 0.8.7 | MIT OR Apache-2.0 |
| crossbeam-epoch 0.9.20 | MIT OR Apache-2.0 |
| crossbeam-utils 0.8.22 | MIT OR Apache-2.0 |
| either 1.16.0 | MIT OR Apache-2.0 |
| equivalent 1.0.2 | Apache-2.0 OR MIT |
| flate2 1.1.9 | MIT OR Apache-2.0 |
| hashbrown 0.17.1 | MIT OR Apache-2.0 |
| indexmap 2.14.0 | Apache-2.0 OR MIT |
| itoa 1.0.18 | MIT OR Apache-2.0 |
| log 0.4.35 | MIT OR Apache-2.0 |
| memchr 2.8.3 | Unlicense OR MIT |
| miniz_oxide 0.8.9 | MIT OR Zlib OR Apache-2.0 |
| quick-xml 0.42.0 | MIT |
| rayon 1.12.0 | MIT OR Apache-2.0 |
| rayon-core 1.13.0 | MIT OR Apache-2.0 |
| robust 1.2.0 | MIT OR Apache-2.0 |
| serde 1.0.230 | MIT OR Apache-2.0 |
| serde_core 1.0.230 | MIT OR Apache-2.0 |
| serde_json 1.0.157 | MIT OR Apache-2.0 |
| simd-adler32 0.3.10 | MIT |
| smallvec 1.16.6 | MIT OR Apache-2.0 |
| thiserror 2.0.21 | MIT OR Apache-2.0 |
| typed-path 0.13.0 | MIT OR Apache-2.0 |
| zeroize 1.9.0 | Apache-2.0 OR MIT |
| zip 9.7.3 | MIT |
| zlib-rs 0.6.6 | Zlib |
| zmij 1.0.23 | MIT |
| zopfli 0.8.3 | Apache-2.0 |

### memchr

```text
The MIT License (MIT)

Copyright (c) 2015 Andrew Gallant

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in
all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN
THE SOFTWARE.
```

### quick-xml

```text
The MIT License (MIT)

Copyright (c) 2016 Johann Tuffe

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:


The above copyright notice and this permission notice shall be included in
all copies or substantial portions of the Software.


THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT.  IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN
THE SOFTWARE.
```

### simd-adler32

```text
MIT License

Copyright (c) [2021] [Marvin Countryman]

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

### zip

```text
The MIT License (MIT)

Copyright (c) 2014 Mathijs van de Nes

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

### zlib-rs

```text
(C) 2024 Trifecta Tech Foundation

This software is provided 'as-is', without any express or implied
warranty. In no event will the authors be held liable for any damages
arising from the use of this software.

Permission is granted to anyone to use this software for any purpose,
including commercial applications, and to alter it and redistribute it
freely, subject to the following restrictions:

1. The origin of this software must not be misrepresented; you must not
   claim that you wrote the original software. If you use this software
   in a product, an acknowledgment in the product documentation would be
   appreciated but is not required.

2. Altered source versions must be plainly marked as such, and must not be
   misrepresented as being the original software.

3. This notice may not be removed or altered from any source distribution.
```

### zmij

```text
Permission is hereby granted, free of charge, to any
person obtaining a copy of this software and associated
documentation files (the "Software"), to deal in the
Software without restriction, including without
limitation the rights to use, copy, modify, merge,
publish, distribute, sublicense, and/or sell copies of
the Software, and to permit persons to whom the Software
is furnished to do so, subject to the following
conditions:

The above copyright notice and this permission notice
shall be included in all copies or substantial portions
of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF
ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED
TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A
PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT
SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY
CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION
OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR
IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER
DEALINGS IN THE SOFTWARE.
```

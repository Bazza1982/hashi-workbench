# Third-party licences — Blackboard runtime libraries

These files are shipped verbatim (minified distribution builds) under
`public/blackboard/libs/`. Each entry lists the licence the upstream project
declares for that distribution file, plus its copyright line. Nothing here is
modified except `katex-0.16.11.min.css`, whose `@font-face` sources are inlined
as `data:` URIs (see `README.md`); the licence is unaffected by that transform.

## motion 12.23.6 — MIT
Copyright (c) 2024 Framer B.V.
Source: <https://unpkg.com/motion@12.23.6/dist/motion.js>

## Konva 9.3.16 — MIT
Copyright (c) 2014-present Anton Lavrenov
Source: <https://unpkg.com/konva@9.3.16/konva.min.js>

## three.js 0.160.1 — MIT
Copyright (c) 2010-2024 three.js authors
Source: <https://unpkg.com/three@0.160.1/build/three.min.js>

## Matter.js 0.20.0 — MIT
Copyright (c) 2014 Liam Brummitt
Source: <https://unpkg.com/matter-js@0.20.0/build/matter.min.js>

## Apache ECharts 5.5.1 — Apache-2.0
Copyright 2017-2024 The Apache Software Foundation
Source: <https://unpkg.com/echarts@5.5.1/dist/echarts.min.js>

[Apache License 2.0](../../../LICENSES/Apache-2.0.txt) and [upstream NOTICE](ECHARTS-NOTICE.txt).

## KaTeX 0.16.11 — MIT
Copyright (c) 2013-2020 Khan Academy and other contributors
Source: <https://unpkg.com/katex@0.16.11/dist/katex.min.js> (+ `dist/katex.min.css`, `dist/fonts/*.woff2`)

## MIT licence text (applies to motion, Konva, three.js, Matter.js, KaTeX)

Permission is hereby granted, free of charge, to any person obtaining a copy of
this software and associated documentation files (the "Software"), to deal in
the Software without restriction, including without limitation the rights to
use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of
the Software, and to permit persons to whom the Software is furnished to do so,
subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS
FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR
COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER
IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN
CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.

// 组装 Cubism 模型目录：moc3 + 贴图 + 重建 model3.json
const fs = require('fs');
const path = require('path');

const EX = 'M:/睦子米/tools/live2d/extract';
const TEX = path.join(EX, 'tex');
const OUT = 'M:/睦子米/panel/pet/model';
fs.mkdirSync(OUT, { recursive: true });

function pick(dir, re) {
  const list = fs.readdirSync(dir).filter((f) => re.test(f));
  return list.sort()[0] || '';
}

// 主模型：833KB 那个，配 texture_00 / texture_01（4K）
const moc = pick(EX, /^moc_376_833024\.moc3$/);
const tex0 = pick(TEX, /^texture_00_4096x4096_37\.png$/);
const tex1 = pick(TEX, /^texture_01_4096x4096_49\.png$/);
console.log('moc=', moc, 'tex0=', tex0, 'tex1=', tex1);

fs.copyFileSync(path.join(EX, moc), path.join(OUT, 'model.moc3'));
fs.copyFileSync(path.join(TEX, tex0), path.join(OUT, 'tex_00.png'));
fs.copyFileSync(path.join(TEX, tex1), path.join(OUT, 'tex_01.png'));

const model3 = {
  Version: 3,
  FileReferences: {
    Moc: 'model.moc3',
    Textures: ['tex_00.png', 'tex_01.png'],
    Physics: '',
    Pose: '',
    DisplayInfo: '',
    Expressions: [],
    Motions: {},
  },
  Groups: [
    { Target: 'Parameter', Name: 'EyeBlink', Ids: [] },
    { Target: 'Parameter', Name: 'LipSync', Ids: [] },
  ],
  HitAreas: [],
};
fs.writeFileSync(path.join(OUT, 'model.model3.json'), JSON.stringify(model3, null, 2), 'utf8');

const st = (f) => Math.round(fs.statSync(path.join(OUT, f)).size / 1024) + ' KB';
console.log('输出目录:', OUT);
for (const f of fs.readdirSync(OUT)) console.log('  ', f, st(f));

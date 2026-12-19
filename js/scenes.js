/* 幻境行记 · 场景表（经典脚本，挂 window.HJ）
 * 数据来源：docs/01_美术设定.md §2.1 / §2.2 / §2.3
 * 坐标均为底图归一化坐标 0~1；camX ∈ [-1,1]（左边缘 -1），zoom ∈ [0,1]。
 */
(function () {
  'use strict';
  var HJ = (window.HJ = window.HJ || {});

  HJ.SCENES = [
    {
      id: 'meadow', name: '风起草原', en: 'Windward Meadow',
      poem: '风过青丘千重浪，白车轻转云影长。',
      bg: 'assets/bg/bg_meadow.jpg',
      accent: '#7EC878', accentSoft: '#F5DC84', season: 'dandelion',
      defaultWeather: 'sunny', defaultTime: 'day',
      sun: [0.12, 0.14], waterY: null,
      lights: [], fireflyY: [0.56, 0.88],
      spot: { name: '风车崖畔', side: 'left' },
      fallback: ['#5A9FD4', '#A8D4C2', '#6E9448']
    },
    {
      id: 'sakura', name: '樱落之里', en: 'Sakura Shrine Village',
      poem: '朱门花雨浮灯暖，一溪春水照重楼。',
      bg: 'assets/bg/bg_sakura.jpg',
      accent: '#F5A3BE', accentSoft: '#FFD28C', season: 'sakura',
      defaultWeather: 'petals', defaultTime: 'dawn',
      sun: [0.48, 0.22], waterY: [0.72, 0.98],
      lights: [[0.19, 0.77], [0.29, 0.49], [0.72, 0.60], [0.83, 0.75]], fireflyY: [0.55, 0.9],
      spot: { name: '灯影花阶', side: 'right' },
      fallback: ['#9E6E9E', '#D98FA8', '#5E4658']
    },
    {
      id: 'lake', name: '星落冰湖', en: 'Starfall Glacial Lake',
      poem: '长夜垂光落冰镜，孤舟守星照雪峰。',
      bg: 'assets/bg/bg_lake.jpg',
      accent: '#66E0C2', accentSoft: '#A6D4FF', season: 'snow',
      defaultWeather: 'snow', defaultTime: 'night',
      sun: [0.50, 0.24], waterY: [0.56, 0.98],
      lights: [[0.32, 0.65], [0.40, 0.72], [0.32, 0.88]], fireflyY: [0.6, 0.9],
      spot: { name: '泊星栈桥', side: 'left' },
      fallback: ['#162D52', '#2E6A8E', '#1E4B6B']
    },
    {
      id: 'sea', name: '碧海云岛', en: 'Azure Cliff & Lighthouse',
      poem: '白鸥掠过千顷碧，一塔临风听潮生。',
      bg: 'assets/bg/bg_sea.jpg',
      accent: '#5EC8F5', accentSoft: '#FFF4DF', season: 'cloud',
      defaultWeather: 'sunny', defaultTime: 'day',
      sun: [0.38, 0.48], waterY: [0.56, 0.88],
      lights: [[0.72, 0.40]], fireflyY: null,
      spot: { name: '望海灯岬', side: 'right' },
      fallback: ['#2E86DE', '#8AD1E8', '#2998A8']
    },
    {
      id: 'autumn', name: '枫火秋谷', en: 'Crimson Maple Valley',
      poem: '霜枫燃尽半山霞，石桥流水映孤亭。',
      bg: 'assets/bg/bg_autumn.jpg',
      accent: '#F08A4B', accentSoft: '#FFD48A', season: 'maple',
      defaultWeather: 'sunny', defaultTime: 'dusk',
      sun: [0.32, 0.20], waterY: [0.65, 0.98],
      lights: [[0.70, 0.52], [0.91, 0.52]], fireflyY: [0.6, 0.9],
      spot: { name: '听溪枫亭', side: 'right' },
      fallback: ['#9E5B52', '#D97B4A', '#5E3E33']
    },
    {
      id: 'skyisland', name: '云上仙岛', en: 'Celestial Cloud Isles',
      poem: '飞瀑垂云悬玉阙，长虹绕树入仙岚。',
      bg: 'assets/bg/bg_skyisland.jpg',
      accent: '#D9B6FF', accentSoft: '#FFE294', season: 'lantern',
      defaultWeather: 'fog', defaultTime: 'dusk',
      sun: [0.55, 0.24], waterY: null,
      lights: [[0.17, 0.76], [0.76, 0.82], [0.50, 0.42], [0.57, 0.28]], fireflyY: [0.3, 0.85],
      spot: { name: '云崖古灯', side: 'left', zoom: 0.78 },
      fallback: ['#7D6CA8', '#D9A7B8', '#5C5375']
    }
  ];
  HJ.SCENES.forEach(function (s, i) { s.index = i; });

  HJ.WEATHERS = ['sunny', 'rain', 'storm', 'snow', 'fog', 'petals'];
  HJ.WEATHER_NAMES = { sunny: '晴', rain: '雨', storm: '雷雨', snow: '雪', fog: '雾', petals: '落樱' };
  HJ.TIMES = ['dawn', 'day', 'dusk', 'night'];
  HJ.TIME_NAMES = { dawn: '清晨', day: '白昼', dusk: '黄昏', night: '夜晚' };
  HJ.QUALITY_NAMES = ['省电', '均衡', '高清'];

  /** 按 id 或下标取场景，找不到返回 null */
  HJ.getScene = function (key) {
    if (typeof key === 'number') return HJ.SCENES[key] || null;
    for (var i = 0; i < HJ.SCENES.length; i++) if (HJ.SCENES[i].id === key) return HJ.SCENES[i];
    return null;
  };
})();

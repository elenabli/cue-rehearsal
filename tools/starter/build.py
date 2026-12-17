#!/usr/bin/env python3
"""Builds the starter library (ready scenes) from public-domain sources.

Sources (clone or download them first, then pass their folders):
  RusDraCor TEI (CC0, texts in the public domain): https://github.com/dracor-org/rusdracor  -> tei/
  Moby Shakespeare XML by Jon Bosak (public domain), as packaged by NLTK:
    https://raw.githubusercontent.com/nltk/nltk_data/gh-pages/packages/corpora/shakespeare.zip

  python3 tools/starter/build.py --rus /path/rusdracor/tei --shakespeare /path/shakespeare

Writes dist/starter/<id>.json (the play) and dist/starter.js (the catalog shown in the app).
"""
import argparse, json, os, re, xml.etree.ElementTree as ET

TEI = {'t': 'http://www.tei-c.org/ns/1.0'}
XML_ID = '{http://www.w3.org/XML/1998/namespace}id'
ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

def clean(text):
    return re.sub(r'\s+', ' ', text or '').strip()

def bracket(text):
    text = clean(text)
    while True:
        before = text
        text = text.strip(' .,')
        if text.startswith('(') and text.endswith(')'): text = text[1:-1]
        elif text.startswith('(') and text.count('(') > text.count(')'): text = text[1:]
        elif text.endswith(')') and text.count(')') > text.count('('): text = text[:-1]
        if text == before: break
    return '[' + text + ']' if text else ''

# ---------- RusDraCor TEI ----------
def tei_inline(el):
    """Text of a <p> or <l>, with <stage> inside it as [direction]."""
    out = [el.text or '']
    for c in el:
        tag = c.tag.split('}')[1]
        if tag == 'stage':
            out.append(' ' + bracket(''.join(c.itertext())) + ' ')
        else:
            out.append(tei_inline(c))
        out.append(c.tail or '')
    return clean(''.join(out))

def tei_div_lines(div, names):
    """CHARACTER: text lines for one scene; stage directions between speeches become [lines]."""
    out = []
    for c in div:
        tag = c.tag.split('}')[1]
        if tag == 'stage':
            b = bracket(''.join(c.itertext()))
            if b: out.append(b)
        elif tag == 'sp':
            who = (c.get('who') or '').split()[0].lstrip('#')
            name = names.get(who)
            if not name:
                raise SystemExit('unknown speaker ' + who)
            parts = []
            for p in c:
                ptag = p.tag.split('}')[1]
                if ptag == 'speaker': continue
                if ptag == 'stage': parts.append(bracket(''.join(p.itertext())))
                elif ptag in ('p', 'l', 'lg'):
                    parts.append(tei_inline(p) if ptag != 'lg' else ' '.join(tei_inline(l) for l in p))
            text = clean(' '.join(x for x in parts if x))
            if text: out.append(name + ': ' + text)
    return out

def tei_play(path):
    root = ET.parse(path).getroot()
    names, gender = {}, {}
    for p in root.findall('.//t:person', TEI):
        pid = p.get(XML_ID)
        names[pid] = clean(p.find('t:persName', TEI).text).upper()
        gender[names[pid]] = {'MALE': 'm', 'FEMALE': 'f'}.get(p.get('sex'), '')
    return root, names, gender

def tei_scenes(root):
    """Leaf divs (scenes / configurations) in order, with the act they belong to."""
    body = root.find('.//t:body', TEI)
    found = []
    def walk(div, act):
        kids = div.findall('t:div', TEI)
        if not kids:
            found.append((act, div)); return
        for k in kids:
            h = k.find('t:head', TEI)
            walk(k, clean(h.text) if k.get('type') == 'act' and h is not None else act)
    walk(body, '')
    return found

# ---------- Moby Shakespeare XML ----------
def sh_text(el):
    out = [el.text or '']
    for c in el:
        out.append(' ' + bracket(''.join(c.itertext())) + ' ' if c.tag == 'STAGEDIR' else ''.join(c.itertext()))
        out.append(c.tail or '')
    return clean(''.join(out))

def sh_scene(path, act_no, scene_no, start=None, stop=None):
    root = ET.parse(path).getroot()
    act = root.findall('ACT')[act_no - 1]
    scene = act.findall('SCENE')[scene_no - 1]
    out, started = [], start is None
    for c in scene:
        if c.tag == 'STAGEDIR':
            if started: out.append(bracket(c.text))
        elif c.tag == 'SPEECH':
            speaker = clean(c.find('SPEAKER').text).upper()
            text = clean(' '.join(sh_text(x) if x.tag == 'LINE' else bracket(x.text) for x in c if x.tag in ('LINE', 'STAGEDIR')))
            if not started and start(speaker, text): started = True
            if started and stop and stop(speaker, text): break
            if started and text: out.append(speaker + ': ' + text)
    return clean(scene.find('TITLE').text), out

# ---------- The library ----------
# Places where the source marks spoken words as a stage direction.
FIXES = {'[Глубокие, пленительные тайны]': '(Глубокие, пленительные тайны),'}

ROMAN = {'I': 1, 'II': 2, 'III': 3, 'IV': 4, 'V': 5, 'VI': 6, 'VII': 7, 'VIII': 8, 'IX': 9, 'X': 10, 'XI': 11, 'XII': 12}

def build(rus, shake):
    plays = []

    def tei(id, file, title, author, blurb, ages, pick=None, scene_title=None):
        root, names, gender = tei_play(os.path.join(rus, file))
        scenes = []
        for n, (act, div) in enumerate(tei_scenes(root)):
            if pick and not pick(n, act, div): continue
            h = div.find('t:head', TEI)
            head = clean(h.text) if h is not None else ''
            name = scene_title(len(scenes), act, head) if scene_title else head
            lines = tei_div_lines(div, names)
            for wrong, right in FIXES.items():
                lines = [l.replace(wrong, right) for l in lines]
            if any(re.match(r'^[^\[]+: ', l) for l in lines):
                scenes.append({'title': name, 'script': '\n'.join(lines)})
        add(id, 'ru-RU', title, author, blurb, scenes, gender, ages)

    def add(id, lang, title, author, blurb, scenes, gender, ages):
        speakers = []
        for s in scenes:
            for l in s['script'].split('\n'):
                m = re.match(r'^([^\[\]:]+): ', l)
                if m and m.group(1) not in speakers: speakers.append(m.group(1))
        info = {n: {k: v for k, v in (('gender', gender.get(n, '')), ('age', ages.get(n, 'adult'))) if v} for n in speakers}
        lines = {n: sum(1 for s in scenes for l in s['script'].split('\n') if l.startswith(n + ': ')) for n in speakers}
        play = {'title': title, 'author': author, 'language': lang, 'cast': speakers, 'castInfo': info,
                'scenes': [{'title': s['title'], 'script': s['script'], 'kind': 'dialogue', 'index': 0} for s in scenes]}
        plays.append({'id': id, 'lang': lang[:2], 'title': title, 'author': author, 'blurb': blurb,
                      'roles': [{'name': n, 'lines': lines[n]} for n in speakers if lines[n]], 'scenes': len(scenes), 'play': play})

    yavl = lambda i, act, head: 'Явление ' + str(ROMAN.get(head, head))

    # Russian
    tei('proposal', 'chekhov-predlozhenie.xml', 'Предложение', 'А. П. Чехов',
        'Шутка в одном действии: Ломов приехал свататься, а спорят о Воловьих Лужках.',
        {'ЧУБУКОВ': 'old', 'НАТАЛЬЯ СТЕПАНОВНА': 'young', 'ЛОМОВ': 'adult'}, scene_title=yavl)
    tei('bear', 'chekhov-medved.xml', 'Медведь', 'А. П. Чехов',
        'Шутка в одном действии: вдова в трауре и кредитор, который не уйдёт без денег.',
        {'ЛУКА': 'old', 'ПОПОВА': 'young', 'СМИРНОВ': 'adult'}, scene_title=yavl)
    tei('mozart', 'pushkin-mocart-i-saleri.xml', 'Моцарт и Сальери', 'А. С. Пушкин',
        'Маленькая трагедия в стихах, две сцены на двоих.',
        {'МОЦАРТ': 'young', 'САЛЬЕРИ': 'adult'},
        scene_title=lambda i, act, head: 'Сцена ' + str(i + 1))
    # «Чайка», act 4: Nina comes back to Treplev (the configuration where only the two of them speak, near the end).
    def seagull(n, act, div):
        whos = {sp.get('who') for sp in div.findall('t:sp', TEI)}
        return act == 'Действие четвертое' and whos == {'#treplev', '#nina'}
    tei('seagull', 'chekhov-chaika.xml', 'Чайка: Нина и Треплев', 'А. П. Чехов',
        'Действие четвёртое: Нина возвращается к Треплеву. «Я — чайка… Нет, не то».',
        {'НИНА': 'young', 'ТРЕПЛЕВ': 'young'}, pick=seagull, scene_title=lambda i, act, head: 'Действие четвёртое')
    tei('storm', 'ostrovsky-groza.xml', 'Гроза: Катерина и Варвара', 'А. Н. Островский',
        'Действие первое, явление седьмое: «Отчего люди не летают так, как птицы?»',
        {'КАТЕРИНА': 'young', 'ВАРВАРА': 'young', 'БАРЫНЯ': 'old'},
        pick=lambda n, act, div: act == 'Действие первое' and clean(div.find('t:head', TEI).text) == 'Явление седьмое',
        scene_title=lambda i, act, head: 'Действие первое, явление седьмое')

    # English (Shakespeare)
    sh = lambda f: os.path.join(shake, f)
    title, lines = sh_scene(sh('r_and_j.xml'), 2, 2)
    add('romeo', 'en-GB', 'Romeo and Juliet: the balcony', 'William Shakespeare',
        'Act 2, Scene 2. Romeo in the orchard, Juliet at her window.',
        [{'title': 'Act 2, Scene 2', 'script': '\n'.join(lines)}], {'ROMEO': 'm', 'JULIET': 'f', 'NURSE': 'f'},
        {'ROMEO': 'young', 'JULIET': 'young', 'NURSE': 'old'})
    title, lines = sh_scene(sh('hamlet.xml'), 3, 1, start=lambda s, t: s == 'HAMLET', stop=lambda s, t: s != 'HAMLET' and s != 'OPHELIA')
    add('hamlet', 'en-GB', 'Hamlet: To be, or not to be', 'William Shakespeare',
        'Act 3, Scene 1. The soliloquy, then Hamlet and Ophelia.',
        [{'title': 'Act 3, Scene 1', 'script': '\n'.join(lines)}], {'HAMLET': 'm', 'OPHELIA': 'f'},
        {'HAMLET': 'young', 'OPHELIA': 'young'})
    title, lines = sh_scene(sh('macbeth.xml'), 1, 7)
    add('macbeth', 'en-GB', 'Macbeth: If it were done', 'William Shakespeare',
        'Act 1, Scene 7. Macbeth doubts; Lady Macbeth will not let him.',
        [{'title': 'Act 1, Scene 7', 'script': '\n'.join(lines)}], {'MACBETH': 'm', 'LADY MACBETH': 'f'}, {})
    title, lines = sh_scene(sh('j_caesar.xml'), 4, 3, stop=lambda s, t: s not in ('BRUTUS', 'CASSIUS'))
    add('caesar', 'en-GB', 'Julius Caesar: the quarrel', 'William Shakespeare',
        'Act 4, Scene 3. Brutus and Cassius in the tent.',
        [{'title': 'Act 4, Scene 3', 'script': '\n'.join(lines)}], {'BRUTUS': 'm', 'CASSIUS': 'm'}, {})
    return plays

def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--rus', required=True); ap.add_argument('--shakespeare', required=True)
    a = ap.parse_args()
    plays = build(a.rus, a.shakespeare)
    out = os.path.join(ROOT, 'dist', 'starter')
    os.makedirs(out, exist_ok=True)
    for p in plays:
        with open(os.path.join(out, p['id'] + '.json'), 'w', encoding='utf-8') as f:
            json.dump(p['play'], f, ensure_ascii=False, indent=0)
    catalog = [{k: p[k] for k in ('id', 'lang', 'title', 'author', 'blurb', 'roles', 'scenes')} for p in plays]
    with open(os.path.join(ROOT, 'dist', 'starter.js'), 'w', encoding='utf-8') as f:
        f.write('// Ready scenes (public domain). Generated by tools/starter/build.py; the texts are in starter/<id>.json.\n')
        f.write('window.CueStarter=' + json.dumps(catalog, ensure_ascii=False) + ';\n')
    for p in plays:
        print(p['id'], p['scenes'], 'scenes', ', '.join(f"{r['name']} {r['lines']}" for r in p['roles']))

main()

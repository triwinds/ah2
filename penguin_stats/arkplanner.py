from functools import lru_cache
import requests
import os
import json
from datetime import datetime
from pathlib import Path
import app

penguin_base_url = 'https://penguin-stats.io/PenguinStats'
cache_path = app.cache_path.joinpath('penguin_cache.json')


def _game_data_version():
    version_path = app.cache_path / 'data_version.txt'
    return version_path.read_text().strip() if version_path.exists() else None


def invalidate_cache():
    cache_path.unlink(missing_ok=True)
    load_cache.cache_clear()
    get_all_materials.cache_clear()
    get_main_stage_map.cache_clear()


def update_cache():
    cache = {
        'cache_time': datetime.now().strftime('%Y-%m-%d %H:%M:%S'),
        'game_data_version': _game_data_version(),
        'items': get_all_items_from_api(),
        'stages': get_all_stages_from_api()
    }
    temporary_path = Path(str(cache_path) + '.tmp')
    with temporary_path.open('w') as f:
        json.dump(cache, f)
    os.replace(temporary_path, cache_path)
    load_cache.cache_clear()
    get_all_materials.cache_clear()
    get_main_stage_map.cache_clear()
    return load_cache()


@lru_cache(1)
def load_cache():
    if os.path.exists(cache_path):
        with open(cache_path, 'r') as f:
            cache = json.load(f)
        if cache.get('game_data_version') == _game_data_version():
            return cache
    return update_cache()


def get_all_items_from_api():
    response = requests.get(penguin_base_url + '/api/v2/items', timeout=15)
    response.raise_for_status()
    return response.json()


def get_all_stages_from_api():
    response = requests.get(penguin_base_url + '/api/v2/stages', timeout=15)
    response.raise_for_status()
    return response.json()


def get_all_items():
    return load_cache()['items']


def get_all_items_map():
    return {x['itemId']: x for x in get_all_items()}


def get_all_stages():
    return load_cache()['stages']


def get_cache_time():
    return load_cache()['cache_time']


@lru_cache(1)
def get_all_materials():
    items = get_all_items()
    materials = list(filter(lambda x: x['itemType'] in ['MATERIAL', 'ARKPLANNER'], items))
    return sorted(materials, key=lambda k: k['rarity'], reverse=True)


@lru_cache(1)
def get_main_stage_map():
    stages = get_all_stages()
    main_stages = list(filter(lambda x: x['stageType'] in ('MAIN', 'SUB'), stages))
    stage_map = {}
    for stage in main_stages:
        stage_map[stage['stageId']] = stage
    return stage_map


def get_plan(required, owned, extra_outc=False, exp_demand=False, gold_demand=True,
             input_lang='id', output_lang='id', server='CN'):
    url = 'https://planner.penguin-stats.io/plan'
    post_data = {
        'required': required,
        'owned': owned,
        'extra_outc': extra_outc,  # 考虑合成副产物
        'exp_demand': exp_demand,  # 大量需求经验
        'gold_demand': gold_demand,  # 大量需求龙门币
        'input_lang': input_lang,
        'output_lang': output_lang,
        'server': server
    }
    print(post_data)
    resp = requests.post(url, json=post_data)
    return resp.json()


def cvt_to_item_name_map(item_map):
    all_item_map = {x['itemId']: x for x in get_all_items()}
    res = {}
    for k in item_map.keys():
        info = all_item_map.get(k)
        if info:
            res[info['name']] = item_map[k]
    return res


if __name__ == '__main__':
    print(get_all_materials())

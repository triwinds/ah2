import json
import os
from datetime import datetime

import requests

import app
from automator import BaseAutomator
from constants import GAME_DATA_URL
import logging


logger = logging.getLogger(__name__)
app.init()
game_data_url = GAME_DATA_URL


def get_cache_path(cache_file_name):
    return app.cache_path.joinpath(cache_file_name)


common_cache_file = get_cache_path('common_cache.json')
inventory_cache_file = app.cache_path.joinpath('inventory_items_cache.json')


def update_net_cache(cache_file_name, url):
    filepath = get_cache_path(cache_file_name)
    rc = 0
    resp = None
    while rc <= 5:
        rc += 1
        resp = requests.get(url)
        if resp.status_code / 100 == 2:
            break
        logger.warning(f'{cache_file_name}, resp.status_code: {resp.status_code}')
    if resp.status_code / 100 != 2:
        logger.error(f'{cache_file_name}, resp content: {resp.text}')
        raise RuntimeError(f'Fail to get data from url: {url}')
    with open(filepath, 'wb') as f:
        f.write(resp.content)


def load_bytes_cache(cache_file_name, url, force_update=False):
    filepath = get_cache_path(cache_file_name)
    if not os.path.exists(filepath) or force_update:
        update_net_cache(cache_file_name, url)
    with open(filepath, 'rb') as f:
        return f.read()


def load_net_json_cache(cache_file_name, url, encoding='utf-8', force_update=False):
    filepath = get_cache_path(cache_file_name)
    if not os.path.exists(filepath) or force_update:
        update_net_cache(cache_file_name, url)
    with open(filepath, 'r', encoding=encoding) as f:
        return json.load(f)


def load_game_data(table_name):
    url = f'{game_data_url}/{table_name}.json'
    return load_net_json_cache(f'{table_name}_gd_cache.json', url, 'utf-8', False)


def _check_is_need_to_force_update(cache_name: str, cache_time_key: str):
    from datetime import datetime
    current_time = datetime.now().strftime(cache_time_key)
    if not common_cache_file.exists():
        with open(common_cache_file, 'w') as f:
            json.dump({}, f)
    with open(common_cache_file, 'r') as f:
        common_cache = json.load(f)
        update_time = common_cache.get(cache_name, current_time)
    return current_time != update_time


def update_common_cache_by_cache_time_key(cache_name: str, cache_time_key: str):
    from datetime import datetime
    current_time = datetime.now().strftime(cache_time_key)
    with open(common_cache_file, 'r') as f:
        common_cache = json.load(f)
        common_cache[cache_name] = current_time
    with open(common_cache_file, 'w') as f:
        json.dump(common_cache, f)


def read_from_common_cache(cache_name: str):
    with open(common_cache_file, 'r') as f:
        common_cache = json.load(f)
        return common_cache.get(cache_name)


def save_to_common_cache(cache_name: str, cache_value):
    with open(common_cache_file, 'r') as f:
        common_cache = json.load(f)
        common_cache[cache_name] = cache_value
    with open(common_cache_file, 'w') as f:
        json.dump(common_cache, f)


def load_aog_data(force_update: bool = None, cache_key='%Y--%V'):
    logger.warning('load_aog_data() is deprecated and only reads an existing local aog_cache.json.')
    filepath = get_cache_path('aog_cache.json')
    if force_update or not filepath.exists():
        raise RuntimeError('AOG runtime download is no longer supported; use material_recommendation instead.')
    with open(filepath, 'r', encoding='utf-8') as f:
        return json.load(f)


def check_game_data_version():
    url = f'{game_data_url}/data_version.txt'
    try:
        resp = requests.get(url, timeout=15)
        resp.raise_for_status()
    except requests.RequestException:
        if not get_cache_path('data_version.txt').exists():
            raise
        logger.warning('Unable to check game data version; using local cache.', exc_info=True)
        return
    if os.path.exists(get_cache_path('data_version.txt')):
        with open(get_cache_path('data_version.txt'), 'rb') as f:
            cache_version = f.read()
        if cache_version == resp.content:
            logger.debug('Game data is up to date.')
            return
    logger.debug(f'Game data version changed, purge all game data cache.')
    for cache_path in app.cache_path.glob('*_gd_cache.json'):
        logger.debug(f'delete {cache_path}')
        os.remove(cache_path)
    from penguin_stats import arkplanner
    arkplanner.invalidate_cache()
    with open(get_cache_path('data_version.txt'), 'wb') as f:
        f.write(resp.content)


check_game_data_version()


def _unresolved_inventory_items(data, required_item_ids):
    return sorted(item_id for item_id, quantity in data.items()
                  if quantity is None and (required_item_ids is None or item_id in required_item_ids))


def load_inventory(helper: BaseAutomator, force_update=False, cache_key='%Y--%V', *, required_item_ids=None):
    if os.path.exists(inventory_cache_file) and not force_update:
        with open(inventory_cache_file, 'r') as f:
            data = json.load(f)
            if required_item_ids and not data.keys() & set(required_item_ids):
                return update_inventory(helper, cache_key=cache_key, required_item_ids=required_item_ids)
            if data.get('cacheTime') == datetime.now().strftime(cache_key) and (
                required_item_ids is None or not _unresolved_inventory_items(data, required_item_ids)
            ):
                return data
    return update_inventory(helper, cache_key=cache_key, required_item_ids=required_item_ids)


def _merge_inventory_data(merged_data, latest_data):
    for item_id, quantity in latest_data.items():
        if item_id not in merged_data:
            merged_data[item_id] = quantity
            continue
        if quantity is not None:
            merged_data[item_id] = quantity
    return merged_data


def update_inventory(helper: BaseAutomator, cache_key='%Y--%V', *, required_item_ids=None):
    from Arknights.addons.inventory import InventoryAddon
    inventory = helper.addon(InventoryAddon)
    data = {}
    for attempt in range(1, 4):
        _merge_inventory_data(data, inventory.get_inventory_items(True, False))
        unresolved = _unresolved_inventory_items(data, required_item_ids)
        if not unresolved:
            break
        helper.logger.info('Unresolved inventory quantities after scan %d/3: %s', attempt, ', '.join(unresolved))
    else:
        helper.logger.warning('Failed to resolve inventory quantities after retries. Item IDs: %s',
                              ', '.join(unresolved))

    if required_item_ids and not data.keys() & set(required_item_ids):
        helper.logger.warning('库存不包含任何目标物品，保留之前的缓存')
        return data
    data['cacheTime'] = datetime.now().strftime(cache_key)
    with open(inventory_cache_file, 'w') as f:
        json.dump(data, f)
    return data


def get_activity_infos():
    return load_game_data('activity_table')['basicInfo']

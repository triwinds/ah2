import unittest
from unittest.mock import MagicMock, patch

from Arknights.addons.inventory import InventoryAddon


def page(item_id):
    return [{'itemId': item_id, 'itemName': item_id, 'quantity': 3}]


class InventoryPagingTest(unittest.TestCase):
    def scan(self, pages):
        addon = object.__new__(InventoryAddon)
        addon.helper = MagicMock()
        addon.logger = MagicMock()
        addon.addon = MagicMock()
        addon.tap_rect = MagicMock()
        addon._wait_for_inventory_screen = MagicMock()
        addon._next_inventory_page = MagicMock()
        with patch('imgreco.inventory.get_inventory_rect'), patch(
                'imgreco.inventory.get_all_item_details_in_screen', side_effect=pages):
            return addon.get_inventory_items(False, False)

    def test_repeated_first_page_retries_before_finishing(self):
        a, b = page('4002'), page('3211')
        self.assertEqual(self.scan([a, a, b, b, b]), {'4002': 3, '3211': 3})

    def test_stuck_first_page_is_not_a_complete_scan(self):
        with self.assertRaisesRegex(RuntimeError, '首页'):
            self.scan([page('4002')] * 3)

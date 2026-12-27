package expo.modules.glint

import android.annotation.SuppressLint
import android.os.Build
import android.service.quicksettings.Tile
import android.service.quicksettings.TileService

/** "Scan this room" in quick settings. A button, not a switch, so it never looks as if a scan were running. */
class ScanTileService : TileService() {
  override fun onStartListening() {
    super.onStartListening()
    val tile = qsTile ?: return
    tile.label = getString(R.string.gg_scan_this_room)
    tile.state = Tile.STATE_INACTIVE
    tile.updateTile()
  }

  override fun onClick() {
    super.onClick()
    if (isLocked) unlockAndRun { open() } else open()
  }

  @SuppressLint("StartActivityAndCollapseDeprecated")
  private fun open() {
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
      startActivityAndCollapse(AppLinks.pending(this, 21, AppLinks.CAMERA))
    } else {
      @Suppress("DEPRECATION")
      startActivityAndCollapse(AppLinks.intent(this, AppLinks.CAMERA))
    }
  }
}

(() => {
  try {
    const dm = imports.ui.deskletManager;
    let d = null;
    for (let i = 0; i < dm.definitions.length; i++) {
      const def = dm.definitions[i];
      if (def && def.uuid === "prompt-vault@alex" && def.desklet) d = def.desklet;
    }
    if (!d) return "NO_DESKLET";
    try {
      if (d._editDialog) d._editDialog.close();
    } catch (e) {}
    d._openEditor(null);
    const e = d._editDialog;
    e._titleEntry.set_text("Atlas Live Long Content");
    let chunk = "";
    for (let w = 0; w < 20; w++) chunk += "word ";
    let lines = "";
    for (let i = 0; i < 80; i++) lines += "Paragraph " + i + ": " + chunk + "\n";
    e._contentEntry.set_text(lines);
    e._syncContentLayout();
    const mon = Main.layoutManager.primaryMonitor;
    const ch = e._dialog.contentLayout.height;
    const bh = e._dialog.dialogLayout.buttonLayout.height;
    return JSON.stringify({
      chars: e._contentEntry.get_text().length,
      viewportH: e._viewportH,
      bodyMaxH: e._bodyMaxH,
      hintVisible: !!(e._scrollHint && e._scrollHint.visible),
      contentH: ch,
      buttonH: bh,
      total: ch + bh,
      monitorH: mon.height,
      fits: ch + bh <= mon.height,
      bodyStyle: String(e._bodyScroll.style),
      scrollStyle: String(e._scroll.style),
    });
  } catch (err) {
    return "ERR " + err + " " + (err.stack || "");
  }
})()

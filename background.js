const url = chrome.runtime.getURL("index.html");
chrome.action.onClicked.addListener(async () => {
  const [existing] = await chrome.runtime.getContexts({contextTypes:["TAB"],documentUrls:[url]});
  if (existing) {
    await chrome.windows.update(existing.windowId, {focused:true});
    await chrome.tabs.update(existing.tabId, {active:true});
  } else {
    await chrome.tabs.create({url});
  }
});

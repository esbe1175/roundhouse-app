#include <node_api.h>
#include <windows.h>
#include <dwmapi.h>
#include <objbase.h>
#include <shobjidl.h>
#include <algorithm>
#include <cmath>

struct HostState {
  HWND host = nullptr;
  HWND owner = nullptr;
  volatile LONG clickCount = 0;
  volatile LONG doubleClickCount = 0;
  volatile LONG boundsCalls = 0;
  volatile LONG positionUpdates = 0;
  volatile LONG regionUpdates = 0;
  volatile LONG visibilityUpdates = 0;
  volatile LONG paintCount = 0;
  volatile LONG eraseCount = 0;
  volatile LONG suppressedErases = 0;
  bool shownOnce = false;
};
static HostState defaultState;
static constexpr wchar_t kOverlayTransitionsDisabled[]=L"RoundhouseOverlayTransitionsDisabled";
static constexpr wchar_t kOverlayFullscreenPolicy[]=L"RoundhouseOverlayFullscreenPolicy";
static constexpr wchar_t kOverlayFullscreenUpdates[]=L"RoundhouseOverlayFullscreenUpdates";
static constexpr wchar_t kNonRudeWindow[]=L"NonRudeHWND";
static HostState* State(napi_env env, napi_callback_info info) {
  void* data = nullptr;
  napi_get_cb_info(env, info, nullptr, nullptr, nullptr, &data);
  return data ? static_cast<HostState*>(data) : &defaultState;
}
static LRESULT CALLBACK WindowProc(HWND hwnd, UINT msg, WPARAM wp, LPARAM lp) {
  auto* state = reinterpret_cast<HostState*>(GetWindowLongPtrW(hwnd, GWLP_USERDATA));
  if (msg == WM_NCCREATE) {
    state = static_cast<HostState*>(reinterpret_cast<CREATESTRUCTW*>(lp)->lpCreateParams);
    SetWindowLongPtrW(hwnd, GWLP_USERDATA, reinterpret_cast<LONG_PTR>(state));
  }
  if (!state) return DefWindowProcW(hwnd, msg, wp, lp);
  if (msg == WM_PAINT) InterlockedIncrement(&state->paintCount);
  if (msg == WM_ERASEBKGND) {
    InterlockedIncrement(&state->eraseCount);
    // Once MPV owns a child video surface, clearing its host to the class's
    // black brush can flash through during DWM region/resize invalidation.
    // An empty/loading host still uses the ordinary background brush.
    if (GetWindow(hwnd, GW_CHILD)) {
      InterlockedIncrement(&state->suppressedErases);
      return 1;
    }
  }
  // Chromium's last cursor may be the split-view resize cursor. Child video
  // receives mouse events itself, so explicitly restore the arrow on entry.
  if (msg == WM_SETCURSOR && LOWORD(lp) == HTCLIENT) { SetCursor(LoadCursor(nullptr, IDC_ARROW)); return TRUE; }
  if (msg == WM_SETFOCUS) { SetFocus(state->owner); return 0; }
  if (msg == WM_LBUTTONDOWN) { InterlockedIncrement(&state->clickCount); SetFocus(state->owner); return 0; }
  if (msg == WM_LBUTTONDBLCLK) { InterlockedIncrement(&state->doubleClickCount); SetFocus(state->owner); return 0; }
  if (msg == WM_MOUSEACTIVATE) return MA_NOACTIVATE;
  return DefWindowProcW(hwnd, msg, wp, lp);
}
static napi_value Create(napi_env env, napi_callback_info info) {
  auto* state = State(env, info);
  size_t count=1, length=0; napi_value args[1]; void* bytes=nullptr;
  napi_get_cb_info(env,info,&count,args,nullptr,nullptr);
  bool is_buffer=false; if(count) napi_is_buffer(env,args[0],&is_buffer);
  if(!is_buffer || napi_get_buffer_info(env,args[0],&bytes,&length)!=napi_ok || length<sizeof(HWND)) {
    napi_throw_error(env,nullptr,"Expected Electron's native window handle"); return nullptr;
  }
  state->owner=*reinterpret_cast<HWND*>(bytes);
  if(!IsWindow(state->owner)){napi_throw_error(env,nullptr,"Invalid parent window");return nullptr;}
  if(state->host) DestroyWindow(state->host);
  InterlockedExchange(&state->clickCount,0);InterlockedExchange(&state->doubleClickCount,0);
  InterlockedExchange(&state->boundsCalls,0);InterlockedExchange(&state->positionUpdates,0);
  InterlockedExchange(&state->regionUpdates,0);InterlockedExchange(&state->visibilityUpdates,0);
  InterlockedExchange(&state->paintCount,0);InterlockedExchange(&state->eraseCount,0);
  InterlockedExchange(&state->suppressedErases,0);state->shownOnce=false;
  WNDCLASSW cls={};cls.style=CS_DBLCLKS;cls.lpfnWndProc=WindowProc;cls.hInstance=GetModuleHandleW(nullptr);cls.lpszClassName=L"RoundhouseVideoHost";cls.hbrBackground=(HBRUSH)GetStockObject(BLACK_BRUSH);
  RegisterClassW(&cls);
  state->host=CreateWindowExW(WS_EX_NOACTIVATE,cls.lpszClassName,L"",WS_CHILD|WS_CLIPCHILDREN|WS_CLIPSIBLINGS,0,0,1,1,state->owner,nullptr,cls.hInstance,state);
  if(!state->host){napi_throw_error(env,nullptr,"Could not create video host");return nullptr;}
  napi_value result;napi_create_uint32(env,static_cast<uint32_t>(reinterpret_cast<uintptr_t>(state->host)),&result);return result;
}
static bool SameRegion(HWND hwnd, HRGN next) {
  HRGN current=CreateRectRgn(0,0,0,0);
  const bool same=GetWindowRgn(hwnd,current)!=ERROR && EqualRgn(current,next);
  DeleteObject(current);
  return same;
}
static napi_value Bounds(napi_env env,napi_callback_info info){
  auto* state = State(env, info);
  size_t count=13;napi_value args[13];napi_get_cb_info(env,info,&count,args,nullptr,nullptr);
  if(count!=5 && count!=7 && count!=11 && count!=12 && count!=13){napi_throw_error(env,nullptr,"Expected bounds, visibility, and optional clipping");return nullptr;}
  double v[4];bool visible;
  for(int i=0;i<4;i++) if(napi_get_value_double(env,args[i],&v[i])!=napi_ok){napi_throw_type_error(env,nullptr,"Invalid bounds");return nullptr;}
  napi_get_value_bool(env,args[4],&visible);
  double top=0,bottom=0;
  if(count>=7 && (napi_get_value_double(env,args[5],&top)!=napi_ok || napi_get_value_double(env,args[6],&bottom)!=napi_ok)){
    napi_throw_type_error(env,nullptr,"Invalid overlay heights");return nullptr;
  }
  double clip[4]={0,0,1,1};
  if(count>=11) for(int i=0;i<4;i++) {
    if(napi_get_value_double(env,args[7+i],&clip[i])!=napi_ok || !std::isfinite(clip[i])) {
      napi_throw_type_error(env,nullptr,"Invalid video clipping");return nullptr;
    }
    clip[i]=std::clamp(clip[i],0.0,1.0);
  }
  double holes[64];uint32_t holeCount=0;
  if(count>=12) {
    bool array=false;napi_is_array(env,args[11],&array);
    if(!array || napi_get_array_length(env,args[11],&holeCount)!=napi_ok || holeCount>64 || holeCount%4) {
      napi_throw_type_error(env,nullptr,"Invalid overlay rectangles");return nullptr;
    }
    for(uint32_t i=0;i<holeCount;i++) {
      napi_value item;napi_get_element(env,args[11],i,&item);
      if(napi_get_value_double(env,item,&holes[i])!=napi_ok || !std::isfinite(holes[i]) || holes[i]<0 || holes[i]>100000) {
        napi_throw_type_error(env,nullptr,"Invalid overlay rectangle");return nullptr;
      }
    }
  }
  double radius=0;
  if(count==13 && (napi_get_value_double(env,args[12],&radius)!=napi_ok || !std::isfinite(radius) || radius<0 || radius>128)) {
    napi_throw_type_error(env,nullptr,"Invalid corner radius");return nullptr;
  }
  if(state->host){const double scale=GetDpiForWindow(state->owner)/96.0;
    InterlockedIncrement(&state->boundsCalls);
    // Round shared edges, not each width independently: fractional grid cells
    // must meet without a one-pixel seam at Windows display scaling factors.
    const int x=static_cast<int>(std::round(v[0]*scale)),y=static_cast<int>(std::round(v[1]*scale));
    const int width=std::max(1,static_cast<int>(std::round((v[0]+v[2])*scale))-x);
    const int height=std::max(1,static_cast<int>(std::round((v[1]+v[3])*scale))-y);
    RECT current={};GetWindowRect(state->host,&current);
    MapWindowPoints(nullptr,state->owner,reinterpret_cast<POINT*>(&current),2);
    if(current.left!=x || current.top!=y || current.right-current.left!=width || current.bottom-current.top!=height) {
      if(SetWindowPos(state->host,nullptr,x,y,width,height,SWP_NOACTIVATE|SWP_NOZORDER))
        InterlockedIncrement(&state->positionUpdates);
    }
    // Chromium cannot paint over a child HWND. Cut out only the visible toolbar
    // bands; the video client rectangle stays full-sized, so mpv never rescales.
    const int clipTop=std::clamp(static_cast<int>(top*scale),0,height);
    const int clipBottom=std::clamp(static_cast<int>(bottom*scale),0,height-clipTop);
    // Expose Chromium's ambient background only in the actual letterbox bars.
    // Keep the HWND's full client size so MPV's video geometry never changes.
    const int regionLeft=static_cast<int>(clip[0]*width),regionTop=std::max(clipTop,static_cast<int>(clip[1]*height));
    const int regionRight=static_cast<int>(clip[2]*width),regionBottom=std::min(height-clipBottom,static_cast<int>(clip[3]*height));
    const int rounded=static_cast<int>(radius*scale*2);
    HRGN region=rounded>0?CreateRoundRectRgn(regionLeft,regionTop,regionRight+1,regionBottom+1,rounded,rounded):CreateRectRgn(regionLeft,regionTop,regionRight,regionBottom);
    for(uint32_t i=0;i<holeCount;i+=4) {
      HRGN hole=CreateRectRgn(static_cast<int>(std::floor(holes[i]*scale)),static_cast<int>(std::floor(holes[i+1]*scale)),
        static_cast<int>(std::ceil((holes[i]+holes[i+2])*scale)),static_cast<int>(std::ceil((holes[i+1]+holes[i+3])*scale)));
      CombineRgn(region,region,hole,RGN_DIFF);DeleteObject(hole);
    }
    // Palette and hover updates often resend identical bounds. Compare the
    // actual physical window/region, so DPI moves and real clipping changes
    // remain correct without needlessly invalidating MPV's GPU surface.
    if(SameRegion(state->host,region)) DeleteObject(region);
    else if(SetWindowRgn(state->host,region,TRUE)) InterlockedIncrement(&state->regionUpdates);
    else DeleteObject(region);
    if(visible && !state->shownOnce) {
      if(SetWindowPos(state->host,HWND_TOP,0,0,0,0,SWP_NOACTIVATE|SWP_NOMOVE|SWP_NOSIZE))
        InterlockedIncrement(&state->positionUpdates);
      state->shownOnce=true;
    }
    const bool currentlyVisible=(GetWindowLongPtrW(state->host,GWL_STYLE)&WS_VISIBLE)!=0;
    if(visible!=currentlyVisible) {
      ShowWindow(state->host,visible?SW_SHOWNOACTIVATE:SW_HIDE);
      InterlockedIncrement(&state->visibilityUpdates);
    }
  }
  napi_value result;napi_get_undefined(env,&result);return result;
}
static napi_value Geometry(napi_env env,napi_callback_info info){
  auto* state = State(env, info);
  napi_value result;napi_create_object(env,&result);
  size_t count=3;napi_value args[3];napi_get_cb_info(env,info,&count,args,nullptr,nullptr);
  HWND target=state->host;
  if(count==3) {
    bool buffer=false;void* bytes=nullptr;size_t length=0;
    napi_is_buffer(env,args[2],&buffer);
    if(!buffer || napi_get_buffer_info(env,args[2],&bytes,&length)!=napi_ok || length<sizeof(HWND)) {
      napi_throw_type_error(env,nullptr,"Invalid geometry window handle");return nullptr;
    }
    target=*reinterpret_cast<HWND*>(bytes);
    DWORD process=0;GetWindowThreadProcessId(target,&process);
    if(!IsWindow(target) || process!=GetCurrentProcessId()) {
      napi_throw_error(env,nullptr,"Invalid geometry window");return nullptr;
    }
  }
  if(target){
    RECT client={},clip={};GetClientRect(target,&client);
    HRGN region=CreateRectRgn(0,0,0,0);GetWindowRgn(target,region);GetRgnBox(region,&clip);
    if(count>=2) {
      double x=0,y=0;napi_get_value_double(env,args[0],&x);napi_get_value_double(env,args[1],&y);
      const double scale=GetDpiForWindow(target)/96.0;
      napi_value contains;napi_get_boolean(env,PtInRegion(region,static_cast<int>(x*scale),static_cast<int>(y*scale)),&contains);
      napi_set_named_property(env,result,"contains",contains);
    }
    DeleteObject(region);
    POINT origin={};ClientToScreen(target,&origin);
    MONITORINFO monitor={};monitor.cbSize=sizeof(monitor);GetMonitorInfoW(MonitorFromWindow(target,MONITOR_DEFAULTTONEAREST),&monitor);
    const char* keys[]={"width","height","top","bottom","left","right","screenX","screenY","monitorX","monitorY","monitorWidth","monitorHeight"};
    int values[]={client.right,client.bottom,clip.top,clip.bottom,clip.left,clip.right,origin.x,origin.y,monitor.rcMonitor.left,monitor.rcMonitor.top,monitor.rcMonitor.right-monitor.rcMonitor.left,monitor.rcMonitor.bottom-monitor.rcMonitor.top};
    for(int i=0;i<12;i++){napi_value value;napi_create_int32(env,values[i],&value);napi_set_named_property(env,result,keys[i],value);}
    napi_value transitionsDisabled;napi_get_boolean(env,GetPropW(target,kOverlayTransitionsDisabled)!=nullptr,&transitionsDisabled);
    napi_set_named_property(env,result,"overlayTransitionsDisabled",transitionsDisabled);
    const HANDLE fullscreenPolicy=GetPropW(target,kOverlayFullscreenPolicy);
    napi_value configured;napi_get_boolean(env,fullscreenPolicy!=nullptr,&configured);
    napi_set_named_property(env,result,"overlayFullscreenConfigured",configured);
    napi_value fullscreen;napi_get_boolean(env,reinterpret_cast<UINT_PTR>(fullscreenPolicy)==1,&fullscreen);
    napi_set_named_property(env,result,"overlayFullscreen",fullscreen);
    napi_value fullscreenUpdates;napi_create_uint32(env,static_cast<uint32_t>(reinterpret_cast<UINT_PTR>(GetPropW(target,kOverlayFullscreenUpdates))),&fullscreenUpdates);
    napi_set_named_property(env,result,"overlayFullscreenUpdates",fullscreenUpdates);
    napi_value nonRude;napi_get_boolean(env,reinterpret_cast<UINT_PTR>(GetPropW(target,kNonRudeWindow))==1,&nonRude);
    napi_set_named_property(env,result,"overlayNonRude",nonRude);
    napi_value topmost;napi_get_boolean(env,(GetWindowLongPtrW(target,GWL_EXSTYLE)&WS_EX_TOPMOST)!=0,&topmost);
    napi_set_named_property(env,result,"topmost",topmost);
    if(target==state->host) {
      const char* stats[]={"boundsCalls","positionUpdates","regionUpdates","visibilityUpdates","paintCount","eraseCount","suppressedErases"};
      const LONG counts[]={state->boundsCalls,state->positionUpdates,state->regionUpdates,state->visibilityUpdates,state->paintCount,state->eraseCount,state->suppressedErases};
      for(int i=0;i<7;i++){napi_value value;napi_create_int32(env,counts[i],&value);napi_set_named_property(env,result,stats[i],value);}
    }
  }
  return result;
}
// The transparent, owned Chromium window paints rails above the video HWND.
// Its region contains just those rails, so empty parts cannot intercept video,
// chat, divider, or main-window clicks. DWM performs the alpha composition.
static napi_value OverlayRegions(napi_env env,napi_callback_info info) {
  size_t count=2,length=0;napi_value args[2];void* bytes=nullptr;
  napi_get_cb_info(env,info,&count,args,nullptr,nullptr);
  bool buffer=false,array=false;
  if(count!=2 || napi_is_buffer(env,args[0],&buffer)!=napi_ok || !buffer ||
    napi_get_buffer_info(env,args[0],&bytes,&length)!=napi_ok || length<sizeof(HWND)) {
    napi_throw_type_error(env,nullptr,"Expected the overlay window handle");return nullptr;
  }
  HWND overlay=*reinterpret_cast<HWND*>(bytes);
  DWORD process=0;GetWindowThreadProcessId(overlay,&process);
  if(!IsWindow(overlay) || process!=GetCurrentProcessId()) {
    napi_throw_error(env,nullptr,"Invalid overlay window");return nullptr;
  }
  uint32_t rectCount=0;
  if(napi_is_array(env,args[1],&array)!=napi_ok || !array ||
    napi_get_array_length(env,args[1],&rectCount)!=napi_ok || rectCount>64 || rectCount%4) {
    napi_throw_type_error(env,nullptr,"Invalid overlay rectangles");return nullptr;
  }
  double rects[64];
  for(uint32_t i=0;i<rectCount;i++) {
    napi_value item;napi_get_element(env,args[1],i,&item);
    if(napi_get_value_double(env,item,&rects[i])!=napi_ok || !std::isfinite(rects[i]) || rects[i]<0 || rects[i]>100000) {
      napi_throw_type_error(env,nullptr,"Invalid overlay rectangle");return nullptr;
    }
  }
  // Rails appear in place; Windows must not animate their owned window even
  // when CSS transitions are disabled. This DWM attribute is Set-only on some
  // Windows versions. A successful configuration marker belongs to the HWND,
  // disappears on destruction and avoids repeated setters or handle reuse.
  if(!GetPropW(overlay,kOverlayTransitionsDisabled)) {
    BOOL transitionsDisabled=FALSE;
    if(FAILED(DwmGetWindowAttribute(overlay,DWMWA_TRANSITIONS_FORCEDISABLED,&transitionsDisabled,sizeof(transitionsDisabled))) || !transitionsDisabled) {
      transitionsDisabled=TRUE;
      if(FAILED(DwmSetWindowAttribute(overlay,DWMWA_TRANSITIONS_FORCEDISABLED,&transitionsDisabled,sizeof(transitionsDisabled)))) {
        napi_throw_error(env,nullptr,"Could not disable video overlay transitions");return nullptr;
      }
    }
    SetPropW(overlay,kOverlayTransitionsDisabled,reinterpret_cast<HANDLE>(static_cast<INT_PTR>(1)));
  }
  const double scale=GetDpiForWindow(overlay)/96.0;
  RECT client={};GetClientRect(overlay,&client);
  HRGN region=CreateRectRgn(0,0,0,0);
  for(uint32_t i=0;i<rectCount;i+=4) {
    const int left=std::clamp<int>(static_cast<int>(std::floor(rects[i]*scale)),0,client.right);
    const int top=std::clamp<int>(static_cast<int>(std::floor(rects[i+1]*scale)),0,client.bottom);
    const int right=std::clamp<int>(static_cast<int>(std::ceil((rects[i]+rects[i+2])*scale)),0,client.right);
    const int bottom=std::clamp<int>(static_cast<int>(std::ceil((rects[i+1]+rects[i+3])*scale)),0,client.bottom);
    HRGN rail=CreateRectRgn(left,top,right,bottom);
    CombineRgn(region,region,rail,RGN_OR);DeleteObject(rail);
  }
  if(SameRegion(overlay,region)) DeleteObject(region);
  else if(!SetWindowRgn(overlay,region,TRUE)) {
    DeleteObject(region);napi_throw_error(env,nullptr,"Could not shape the video overlay");return nullptr;
  }
  napi_value result;napi_get_undefined(env,&result);return result;
}
// Activating an owned Chromium overlay must preserve its owner's fullscreen
// Shell behavior. This changes only our HWND's taskbar policy, never activation,
// visibility, z-order or geometry. Reapply with force after showing the window
// or receiving TaskbarCreated: hiding it and Explorer restarts erase Shell state.
static napi_value OverlayFullscreen(napi_env env,napi_callback_info info) {
  size_t count=4,length=0;napi_value args[4];void* bytes=nullptr;
  napi_get_cb_info(env,info,&count,args,nullptr,nullptr);
  bool buffer=false,fullscreen=false,force=false;
  if(count>=1) napi_is_buffer(env,args[0],&buffer);
  if((count!=2 && count!=3) || !buffer ||
    napi_get_buffer_info(env,args[0],&bytes,&length)!=napi_ok || length<sizeof(HWND) ||
    napi_get_value_bool(env,args[1],&fullscreen)!=napi_ok ||
    (count==3 && napi_get_value_bool(env,args[2],&force)!=napi_ok)) {
    napi_throw_type_error(env,nullptr,"Expected overlay window handle, fullscreen state and optional force");return nullptr;
  }
  const HWND overlay=*reinterpret_cast<HWND*>(bytes);
  DWORD process=0;GetWindowThreadProcessId(overlay,&process);
  if(!IsWindow(overlay) || process!=GetCurrentProcessId()) {
    napi_throw_error(env,nullptr,"Invalid fullscreen overlay window");return nullptr;
  }
  const auto booleanResult=[&](bool value){napi_value result;napi_get_boolean(env,value,&result);return result;};
  // A full-monitor transparent window must not independently trigger the
  // Shell's heuristic outside fullscreen. Repair this property before checking
  // the cache, since Electron can adjust properties during native transitions.
  bool repaired=false;
  const HANDLE nonRude=GetPropW(overlay,kNonRudeWindow);
  if(fullscreen && nonRude) {
    RemovePropW(overlay,kNonRudeWindow);
    if(GetPropW(overlay,kNonRudeWindow)) return booleanResult(false);
    repaired=true;
  } else if(!fullscreen && reinterpret_cast<UINT_PTR>(nonRude)!=1) {
    if(!SetPropW(overlay,kNonRudeWindow,reinterpret_cast<HANDLE>(static_cast<UINT_PTR>(1)))) return booleanResult(false);
    repaired=true;
  }
  const HANDLE desired=reinterpret_cast<HANDLE>(static_cast<UINT_PTR>(fullscreen?1:2));
  if(!force && !repaired && GetPropW(overlay,kOverlayFullscreenPolicy)==desired) return booleanResult(true);
  // Use a short-lived interface so no stale Explorer COM object survives a
  // taskbar restart. Balance even S_FALSE initializations; changed apartment
  // mode means the thread already has usable COM and must not be uninitialized.
  const HRESULT initialized=CoInitializeEx(nullptr,COINIT_APARTMENTTHREADED);
  if(FAILED(initialized) && initialized!=RPC_E_CHANGED_MODE) {
    RemovePropW(overlay,kOverlayFullscreenPolicy);return booleanResult(false);
  }
  ITaskbarList2* taskbar=nullptr;
  HRESULT status=CoCreateInstance(CLSID_TaskbarList,nullptr,CLSCTX_INPROC_SERVER,IID_PPV_ARGS(&taskbar));
  if(SUCCEEDED(status)) status=taskbar->HrInit();
  if(SUCCEEDED(status)) status=taskbar->MarkFullscreenWindow(overlay,fullscreen?TRUE:FALSE);
  if(taskbar) taskbar->Release();
  if(SUCCEEDED(initialized)) CoUninitialize();
  if(FAILED(status)) {
    RemovePropW(overlay,kOverlayFullscreenPolicy);return booleanResult(false);
  }
  const UINT_PTR updates=reinterpret_cast<UINT_PTR>(GetPropW(overlay,kOverlayFullscreenUpdates))+1;
  SetPropW(overlay,kOverlayFullscreenUpdates,reinterpret_cast<HANDLE>(updates));
  // If recording the cache fails, the next call simply reapplies the policy.
  SetPropW(overlay,kOverlayFullscreenPolicy,desired);
  return booleanResult(true);
}
static napi_value Destroy(napi_env env,napi_callback_info info){auto* state = State(env, info);if(state->host){DestroyWindow(state->host);state->host=nullptr;}InterlockedExchange(&state->clickCount,0);InterlockedExchange(&state->doubleClickCount,0);napi_value result;napi_get_undefined(env,&result);return result;}
static napi_value ConsumeClicks(napi_env env,napi_callback_info info){auto* state = State(env, info);napi_value result;napi_create_int32(env,InterlockedExchange(&state->clickCount,0),&result);return result;}
static napi_value ConsumeDoubleClicks(napi_env env,napi_callback_info info){auto* state = State(env, info);napi_value result;napi_create_int32(env,InterlockedExchange(&state->doubleClickCount,0),&result);return result;}
static void Define(napi_env env, napi_value object, HostState* state) {
  napi_property_descriptor methods[]={{"create",nullptr,Create,nullptr,nullptr,nullptr,napi_default,state},{"bounds",nullptr,Bounds,nullptr,nullptr,nullptr,napi_default,state},{"destroy",nullptr,Destroy,nullptr,nullptr,nullptr,napi_default,state},{"geometry",nullptr,Geometry,nullptr,nullptr,nullptr,napi_default,state},{"consumeClicks",nullptr,ConsumeClicks,nullptr,nullptr,nullptr,napi_default,state},{"consumeDoubleClicks",nullptr,ConsumeDoubleClicks,nullptr,nullptr,nullptr,napi_default,state},{"overlayRegions",nullptr,OverlayRegions,nullptr,nullptr,nullptr,napi_default,state},{"overlayFullscreen",nullptr,OverlayFullscreen,nullptr,nullptr,nullptr,napi_default,state}};
  napi_define_properties(env,object,8,methods);
  napi_value taskbarCreated;napi_create_uint32(env,RegisterWindowMessageW(L"TaskbarCreated"),&taskbarCreated);
  napi_set_named_property(env,object,"taskbarCreatedMessage",taskbarCreated);
}
static napi_value CreateInstance(napi_env env, napi_callback_info) {
  auto* state = new HostState();
  napi_value object; napi_create_object(env, &object);
  Define(env, object, state);
  napi_wrap(env, object, state, [](napi_env, void* data, void*) {
    auto* state = static_cast<HostState*>(data);
    if (IsWindow(state->host)) DestroyWindow(state->host);
    delete state;
  }, nullptr, nullptr);
  return object;
}
static napi_value Init(napi_env env,napi_value exports){
  Define(env, exports, &defaultState);
  napi_property_descriptor factory={"createInstance",nullptr,CreateInstance,nullptr,nullptr,nullptr,napi_default,nullptr};
  napi_define_properties(env,exports,1,&factory);return exports;
}
NAPI_MODULE(NODE_GYP_MODULE_NAME,Init)

#include "lua.h"
#include "lauxlib.h"
#include <time.h>

static int cont(lua_State *L, int status, lua_KContext ctx) {
  (void)status; (void)ctx;
  return lua_gettop(L);
}

static int trampoline(lua_State *L) {
  int n = lua_gettop(L);
  lua_pushvalue(L, lua_upvalueindex(1));
  lua_insert(L, 1);
  lua_callk(L, n, LUA_MULTRET, 0, cont);
  return lua_gettop(L);
}

static int wrap(lua_State *L) {
  luaL_checktype(L, 1, LUA_TFUNCTION);
  lua_pushvalue(L, 1);
  lua_pushcclosure(L, trampoline, 1);
  return 1;
}

/* raw yield from C: yields all args */
static int cyield(lua_State *L) {
  return lua_yield(L, lua_gettop(L));
}

static int nowns(lua_State *L) {
  struct timespec ts;
  clock_gettime(CLOCK_THREAD_CPUTIME_ID, &ts);
  lua_pushnumber(L, (double)ts.tv_sec * 1e9 + (double)ts.tv_nsec);
  return 1;
}

int luaopen_fxc(lua_State *L) {
  lua_newtable(L);
  lua_pushcfunction(L, wrap); lua_setfield(L, -2, "wrap");
  lua_pushcfunction(L, cyield); lua_setfield(L, -2, "yield");
  lua_pushcfunction(L, nowns); lua_setfield(L, -2, "cpuns");
  return 1;
}

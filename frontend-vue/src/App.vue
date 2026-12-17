<template>
  <header class="flex items-center px-6 gap-6 h-14 border-b">
    <RouterLink to="/projects" class="font-bold text-lg">Auto<span>Clip</span></RouterLink>
    <RouterLink to="/projects">Projects</RouterLink>
    <RouterLink to="/">New</RouterLink>
    <RouterLink class="ml-auto" to="/settings">Settings</RouterLink>
  </header>
  <RouterView :key="$route.path" />
</template>

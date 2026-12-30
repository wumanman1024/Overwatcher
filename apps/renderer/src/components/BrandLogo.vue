<script setup lang="ts">
withDefaults(
  defineProps<{
    size?: number
  }>(),
  {
    size: 26
  }
)
</script>

<template>
  <svg
    class="brand-logo-svg"
    :width="size"
    :height="size"
    viewBox="0 0 64 64"
    fill="none"
    aria-hidden="true"
  >
    <defs>
      <linearGradient id="lf-logo-bg" x1="0" y1="0" x2="1" y2="1">
        <stop offset="0%" stop-color="#1a2436" />
        <stop offset="100%" stop-color="#0b1018" />
      </linearGradient>
      <linearGradient id="lf-logo-brand" x1="0" y1="0" x2="1" y2="1">
        <stop offset="0%" stop-color="#34d399" />
        <stop offset="55%" stop-color="#10b981" />
        <stop offset="100%" stop-color="#818cf8" />
      </linearGradient>
    </defs>
    <rect x="2" y="2" width="60" height="60" rx="15" fill="url(#lf-logo-bg)" stroke="#34d399" stroke-opacity="0.35" stroke-width="2" />
    <path
      d="M17 16 a3 3 0 0 1 3-3 h3 a3 3 0 0 1 3 3 v22 h19 a3 3 0 0 1 3 3 v3 a3 3 0 0 1-3 3 h-24 a4 4 0 0 1-4-4 z"
      fill="url(#lf-logo-brand)"
    />
    <rect x="30" y="26" width="6" height="10" rx="2.5" fill="#34d399" />
    <rect x="39" y="17" width="6" height="19" rx="2.5" fill="#6ee7b7" />
    <rect x="30" y="17" width="6" height="6" rx="2.5" fill="#a5b4fc" />
  </svg>
</template>

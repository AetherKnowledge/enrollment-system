<script lang="ts">
	import EnrollmentQueue from '#lib/components/EnrollmentQueue.svelte';
	import type { PageProps } from './$types';
	let { data }: PageProps = $props();
</script>

<svelte:head><title>Enrollment requests | BPC Enrollment System</title></svelte:head>
<EnrollmentQueue {data} kind="requests" />

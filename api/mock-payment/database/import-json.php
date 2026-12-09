<?php
declare(strict_types=1);

if (PHP_SAPI !== 'cli') exit(1);

require __DIR__ . '/postgres.php';

try {
    if ($argc !== 2 || !is_file($argv[1]) || !is_readable($argv[1])) {
        throw new RuntimeException('Usage: php database/import-json.php path/to/wallet.json');
    }

    $source = json_decode(file_get_contents($argv[1]), true, 512, JSON_THROW_ON_ERROR);
    if (!is_array($source) || !isset($source['wallets'], $source['requests'], $source['transactions'], $source['keys'])) {
        throw new RuntimeException('The source does not contain a DemoWallet ledger.');
    }

    $counts = demoWalletPostgresTransaction(function (array &$state) use ($source): array {
        foreach ($state as $entries) {
            if ($entries) throw new RuntimeException('Import requires an empty DemoWallet database.');
        }
        foreach ($state as $collection => $_) {
            $entries = $source[$collection] ?? [];
            if (!is_array($entries)) throw new RuntimeException("Invalid ledger collection: $collection");
            $state[$collection] = $entries;
        }
        return array_map('count', $state);
    });

    echo json_encode($counts, JSON_THROW_ON_ERROR) . PHP_EOL;
} catch (Throwable $error) {
    fwrite(STDERR, $error->getMessage() . PHP_EOL);
    exit(1);
}

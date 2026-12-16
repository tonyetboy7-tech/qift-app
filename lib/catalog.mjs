// Shared product data
export const BRANDS = ['Steam', 'Amazon', 'PlayStation', 'Apple', 'Xbox', 'Nintendo eShop', 'Google Play', 'Netflix', 'Spotify', 'Roblox', 'Uber', 'Airbnb', 'DoorDash', 'Starbucks'];
export const VALUES = [10, 25, 50, 100];
export const BOX_PRICE = 25;
export const BOX_ODDS = [[10, 0.5], [25, 0.3], [50, 0.15], [100, 0.05]]; // average payout = $25
export const BOX_BRANDS = ['Steam', 'Amazon', 'PlayStation', 'Apple', 'Xbox', 'Netflix', 'Spotify', 'Roblox'];
// fee by $QIFT held (whole tokens)
export const FEE_TIERS = [[10_000_000, 0.005], [1_000_000, 0.01], [100_000, 0.0125], [0, 0.015]];
export const feeFor = (qift) => FEE_TIERS.find(([min]) => qift >= min)[1];
export const MEMECOINS = ['PENGU', 'TRUMP', 'BONK', 'WIF', 'FARTCOIN', 'PIPPIN', 'POPCAT', 'MEW', 'GOAT', 'MOODENG', 'PNUT', 'CHILLGUY'];
export const WSOL = 'So11111111111111111111111111111111111111112';
export const USDC = { mainnet: 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v', devnet: '4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU' };
// mints checked against Jupiter at startup, used if the token search is unreachable
export const KNOWN_MINTS = { BONK: 'DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263', WIF: 'EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm', JUP: 'JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN' };

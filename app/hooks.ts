import { useState, useCallback, useEffect } from 'react';
import { Connection, PublicKey } from '@solana/web3.js';
import { MemeOTCClient } from './client';

// Connection setup - you can change this based on your needs
const DEVNET_RPC = "https://api.devnet.solana.com";
const MAINNET_RPC = "https://api.mainnet-beta.solana.com";

// Use devnet for testing, mainnet for production
const connection = new Connection(DEVNET_RPC, 'confirmed');

export const useCreateListing = () => {
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState<string | null>(null);

    const createListing = useCallback(async (
        tokenMint: string,
        tokenAmount: number,
        pricePerToken: number,
        durationHours: number
    ) => {
        setLoading(true);
        setError(null);

        try {
            // Check if wallet is connected
            if (!window.solana || !window.solana.isConnected) {
                throw new Error('Please connect your Solana wallet first');
            }

            const client = new MemeOTCClient(connection, window.solana);
            
            const result = await client.createListing(
                new PublicKey(tokenMint),
                tokenAmount,
                pricePerToken,
                durationHours
            );

            setLoading(false);
            return result;
        } catch (err: any) {
            setError(err.message || 'Failed to create listing');
            setLoading(false);
            throw err;
        }
    }, []);

    return { createListing, loading, error };
};

export const useBuyListing = () => {
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState<string | null>(null);

    const buyListing = useCallback(async (listingId: string) => {
        setLoading(true);
        setError(null);

        try {
            if (!window.solana || !window.solana.isConnected) {
                throw new Error('Please connect your Solana wallet first');
            }

            const client = new MemeOTCClient(connection, window.solana);
            const result = await client.buyListing(listingId);

            setLoading(false);
            return result;
        } catch (err: any) {
            setError(err.message || 'Failed to buy listing');
            setLoading(false);
            throw err;
        }
    }, []);

    return { buyListing, loading, error };
};

export const useCancelListing = () => {
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState<string | null>(null);

    const cancelListing = useCallback(async (listingId: string) => {
        setLoading(true);
        setError(null);

        try {
            if (!window.solana || !window.solana.isConnected) {
                throw new Error('Please connect your Solana wallet first');
            }

            const client = new MemeOTCClient(connection, window.solana);
            const result = await client.cancelListing(listingId);

            setLoading(false);
            return result;
        } catch (err: any) {
            setError(err.message || 'Failed to cancel listing');
            setLoading(false);
            throw err;
        }
    }, []);

    return { cancelListing, loading, error };
};

export const useListings = () => {
    const [listings, setListings] = useState<any[]>([]);
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState<string | null>(null);

    const fetchListings = useCallback(async () => {
        setLoading(true);
        setError(null);

        try {
            // For fetching listings, we don't need a connected wallet
            const dummyWallet = {
                publicKey: new PublicKey("11111111111111111111111111111112"),
                signTransaction: () => Promise.reject("Not implemented"),
                signAllTransactions: () => Promise.reject("Not implemented"),
            };

            const client = new MemeOTCClient(connection, dummyWallet);
            const allListings = await client.getActiveListings();

            setListings(allListings);
            setLoading(false);
        } catch (err: any) {
            setError(err.message || 'Failed to fetch listings');
            setLoading(false);
        }
    }, []);

    const fetchUserListings = useCallback(async (userAddress: string) => {
        setLoading(true);
        setError(null);

        try {
            const dummyWallet = {
                publicKey: new PublicKey("11111111111111111111111111111112"),
                signTransaction: () => Promise.reject("Not implemented"),
                signAllTransactions: () => Promise.reject("Not implemented"),
            };

            const client = new MemeOTCClient(connection, dummyWallet);
            const userListings = await client.getListingsBySeller(userAddress);

            setListings(userListings);
            setLoading(false);
        } catch (err: any) {
            setError(err.message || 'Failed to fetch user listings');
            setLoading(false);
        }
    }, []);

    // Auto-refresh listings every 30 seconds
    useEffect(() => {
        fetchListings();
        const interval = setInterval(fetchListings, 30000);
        return () => clearInterval(interval);
    }, [fetchListings]);

    return { 
        listings, 
        loading, 
        error, 
        refetch: fetchListings,
        fetchUserListings 
    };
};

export const useWallet = () => {
    const [connected, setConnected] = useState(false);
    const [publicKey, setPublicKey] = useState<string | null>(null);

    const connectWallet = useCallback(async () => {
        try {
            if (window.solana) {
                const response = await window.solana.connect();
                setPublicKey(response.publicKey.toString());
                setConnected(true);
                return response.publicKey.toString();
            } else {
                throw new Error('Solana wallet not found! Please install Phantom wallet.');
            }
        } catch (error: any) {
            throw new Error(error.message || 'Failed to connect wallet');
        }
    }, []);

    const disconnectWallet = useCallback(async () => {
        try {
            if (window.solana) {
                await window.solana.disconnect();
                setConnected(false);
                setPublicKey(null);
            }
        } catch (error) {
            console.error('Error disconnecting wallet:', error);
        }
    }, []);

    // Check if wallet is already connected
    useEffect(() => {
        const checkConnection = async () => {
            if (window.solana && window.solana.isConnected) {
                setConnected(true);
                setPublicKey(window.solana.publicKey.toString());
            }
        };
        checkConnection();
    }, []);

    return {
        connected,
        publicKey,
        connectWallet,
        disconnectWallet,
    };
};

// Type declarations for window.solana
declare global {
    interface Window {
        solana?: {
            isPhantom?: boolean;
            isConnected: boolean;
            publicKey: PublicKey;
            connect(): Promise<{ publicKey: PublicKey }>;
            disconnect(): Promise<void>;
            signTransaction(transaction: any): Promise<any>;
            signAllTransactions(transactions: any[]): Promise<any[]>;
        };
    }
}

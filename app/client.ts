import * as anchor from "@coral-xyz/anchor";
import { Program } from "@coral-xyz/anchor";
import { Connection, PublicKey, SystemProgram, SYSVAR_RENT_PUBKEY, Keypair } from "@solana/web3.js";
import { TOKEN_PROGRAM_ID, getAssociatedTokenAddress, createAssociatedTokenAccountInstruction } from "@solana/spl-token";
import { MemeotcPlatform } from "../target/types/memeotc_platform";

// Replace with your actual program ID after deployment
const PROGRAM_ID = new PublicKey("Fg6PaFpoGXkYsidMpWTK6W2BeZ7FEfcYkg476zPFsLnS");

// Replace with your platform wallet address
const PLATFORM_WALLET = new PublicKey("11111111111111111111111111111112");

export class MemeOTCClient {
    private program: Program<MemeotcPlatform>;
    private provider: anchor.AnchorProvider;

    constructor(connection: Connection, wallet: any, programId: PublicKey = PROGRAM_ID) {
        this.provider = new anchor.AnchorProvider(connection, wallet, {
            commitment: "confirmed",
        });
        anchor.setProvider(this.provider);
        
        // Load the program using the IDL
        this.program = anchor.workspace.MemeotcPlatform as Program<MemeotcPlatform>;
    }

    /**
     * Create a new listing
     */
    async createListing(
        tokenMint: PublicKey,
        tokenAmount: number,
        pricePerToken: number,
        durationHours: number
    ) {
        const seller = this.provider.wallet.publicKey;
        const now = Math.floor(Date.now() / 1000);
        
        // Generate listing PDA
        const [listing] = PublicKey.findProgramAddressSync(
            [
                Buffer.from("listing"),
                seller.toBuffer(),
                tokenMint.toBuffer(),
                Buffer.from(now.toString().padStart(8, '0')),
            ],
            this.program.programId
        );

        // Generate escrow token account PDA
        const [escrowTokenAccount] = PublicKey.findProgramAddressSync(
            [Buffer.from("escrow"), listing.toBuffer()],
            this.program.programId
        );

        // Get seller's token account
        const sellerTokenAccount = await getAssociatedTokenAddress(
            tokenMint,
            seller
        );

        try {
            const tx = await this.program.methods
                .createListing(
                    new anchor.BN(tokenAmount),
                    new anchor.BN(pricePerToken),
                    new anchor.BN(durationHours)
                )
                .accounts({
                    listing,
                    seller,
                    tokenMint,
                    sellerTokenAccount,
                    escrowTokenAccount,
                    platformWallet: PLATFORM_WALLET,
                    tokenProgram: TOKEN_PROGRAM_ID,
                    systemProgram: SystemProgram.programId,
                    rent: SYSVAR_RENT_PUBKEY,
                })
                .rpc();

            return { 
                signature: tx, 
                listingId: listing.toString(),
                escrowAccount: escrowTokenAccount.toString()
            };
        } catch (error) {
            console.error("Error creating listing:", error);
            throw error;
        }
    }

    /**
     * Buy an existing listing
     */
    async buyListing(listingId: string) {
        const listing = new PublicKey(listingId);
        const buyer = this.provider.wallet.publicKey;
        
        // Fetch listing data
        const listingAccount = await this.program.account.listing.fetch(listing);
        
        // Generate escrow token account PDA
        const [escrowTokenAccount] = PublicKey.findProgramAddressSync(
            [Buffer.from("escrow"), listing.toBuffer()],
            this.program.programId
        );

        // Get buyer's token account
        const buyerTokenAccount = await getAssociatedTokenAddress(
            listingAccount.tokenMint,
            buyer
        );

        // Check if buyer token account exists, create if not
        const buyerTokenAccountInfo = await this.provider.connection.getAccountInfo(buyerTokenAccount);
        
        let preInstructions = [];
        if (!buyerTokenAccountInfo) {
            preInstructions.push(
                createAssociatedTokenAccountInstruction(
                    buyer,
                    buyerTokenAccount,
                    buyer,
                    listingAccount.tokenMint
                )
            );
        }

        try {
            const tx = await this.program.methods
                .buyListing()
                .accounts({
                    listing,
                    buyer,
                    seller: listingAccount.seller,
                    buyerTokenAccount,
                    escrowTokenAccount,
                    platformWallet: PLATFORM_WALLET,
                    tokenProgram: TOKEN_PROGRAM_ID,
                    systemProgram: SystemProgram.programId,
                    rent: SYSVAR_RENT_PUBKEY,
                })
                .preInstructions(preInstructions)
                .rpc();

            return { signature: tx };
        } catch (error) {
            console.error("Error buying listing:", error);
            throw error;
        }
    }

    /**
     * Cancel an existing listing
     */
    async cancelListing(listingId: string) {
        const listing = new PublicKey(listingId);
        const seller = this.provider.wallet.publicKey;
        
        // Fetch listing data
        const listingAccount = await this.program.account.listing.fetch(listing);
        
        // Verify seller owns this listing
        if (!listingAccount.seller.equals(seller)) {
            throw new Error("Only the seller can cancel this listing");
        }

        // Generate escrow token account PDA
        const [escrowTokenAccount] = PublicKey.findProgramAddressSync(
            [Buffer.from("escrow"), listing.toBuffer()],
            this.program.programId
        );

        // Get seller's token account
        const sellerTokenAccount = await getAssociatedTokenAddress(
            listingAccount.tokenMint,
            seller
        );

        try {
            const tx = await this.program.methods
                .cancelListing()
                .accounts({
                    listing,
                    seller,
                    sellerTokenAccount,
                    escrowTokenAccount,
                    tokenProgram: TOKEN_PROGRAM_ID,
                })
                .rpc();

            return { signature: tx };
        } catch (error) {
            console.error("Error canceling listing:", error);
            throw error;
        }
    }

    /**
     * Get all listings
     */
    async getAllListings() {
        try {
            const listings = await this.program.account.listing.all();
            return listings.map(listing => ({
                id: listing.publicKey.toString(),
                seller: listing.account.seller.toString(),
                tokenMint: listing.account.tokenMint.toString(),
                tokenAmount: listing.account.tokenAmount.toString(),
                pricePerToken: listing.account.pricePerToken.toString(),
                totalPrice: listing.account.totalPrice.toString(),
                createdAt: listing.account.createdAt.toNumber(),
                expiresAt: listing.account.expiresAt.toNumber(),
                isActive: listing.account.isActive,
            }));
        } catch (error) {
            console.error("Error fetching listings:", error);
            throw error;
        }
    }

    /**
     * Get active listings only
     */
    async getActiveListings() {
        try {
            const listings = await this.getAllListings();
            const now = Math.floor(Date.now() / 1000);
            
            return listings.filter(listing => 
                listing.isActive && 
                listing.expiresAt > now
            );
        } catch (error) {
            console.error("Error fetching active listings:", error);
            throw error;
        }
    }

    /**
     * Get listings by seller
     */
    async getListingsBySeller(sellerAddress: string) {
        try {
            const seller = new PublicKey(sellerAddress);
            const listings = await this.program.account.listing.all([
                {
                    memcmp: {
                        offset: 8, // Skip discriminator
                        bytes: seller.toBase58(),
                    }
                }
            ]);
            
            return listings.map(listing => ({
                id: listing.publicKey.toString(),
                seller: listing.account.seller.toString(),
                tokenMint: listing.account.tokenMint.toString(),
                tokenAmount: listing.account.tokenAmount.toString(),
                pricePerToken: listing.account.pricePerToken.toString(),
                totalPrice: listing.account.totalPrice.toString(),
                createdAt: listing.account.createdAt.toNumber(),
                expiresAt: listing.account.expiresAt.toNumber(),
                isActive: listing.account.isActive,
            }));
        } catch (error) {
            console.error("Error fetching seller listings:", error);
            throw error;
        }
    }

    /**
     * Get a specific listing by ID
     */
    async getListing(listingId: string) {
        try {
            const listing = new PublicKey(listingId);
            const listingAccount = await this.program.account.listing.fetch(listing);
            
            return {
                id: listingId,
                seller: listingAccount.seller.toString(),
                tokenMint: listingAccount.tokenMint.toString(),
                tokenAmount: listingAccount.tokenAmount.toString(),
                pricePerToken: listingAccount.pricePerToken.toString(),
                totalPrice: listingAccount.totalPrice.toString(),
                createdAt: listingAccount.createdAt.toNumber(),
                expiresAt: listingAccount.expiresAt.toNumber(),
                isActive: listingAccount.isActive,
            };
        } catch (error) {
            console.error("Error fetching listing:", error);
            throw error;
        }
    }
}

// Helper functions for React integration
export const formatTokenAmount = (amount: string, decimals: number = 6): string => {
    const num = parseFloat(amount) / Math.pow(10, decimals);
    return num.toLocaleString();
};

export const formatPrice = (lamports: string): string => {
    const sol = parseFloat(lamports) / 1e9;
    return `${sol.toFixed(4)} SOL`;
};

export const formatTimeRemaining = (expiresAt: number): string => {
    const now = Math.floor(Date.now() / 1000);
    const timeLeft = expiresAt - now;
    
    if (timeLeft <= 0) return "Expired";
    
    const days = Math.floor(timeLeft / 86400);
    const hours = Math.floor((timeLeft % 86400) / 3600);
    const minutes = Math.floor((timeLeft % 3600) / 60);
    
    if (days > 0) return `${days}d ${hours}h`;
    if (hours > 0) return `${hours}h ${minutes}m`;
    return `${minutes}m`;
};
